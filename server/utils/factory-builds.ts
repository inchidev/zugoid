import { trackedFiles } from '../../shared/snapshots'
import { z } from 'zod'
import { authorize, ServerAction } from '../../shared/authorization'
import { buildInput, buildTargetInput, pipelineTarget, pipelineTargets, type ProjectBuild, type PipelineTarget } from '../../shared/factory-builds'
import { appPath } from '../../shared/paths'
import type { GadgetWebBuild } from '../../shared/gadgets'
import { newId, nowIso } from '../../shared/ids'
import { Permission } from '../../shared/permissions'
import { projectPermissionAllowed } from '../../shared/project-access'
import { readServerSetting, writeServerSetting } from '../../shared/server-settings'
import type { ZugoidEnv } from '../../workers/env'
import { withIntegrations } from '../../workers/integrations'
import { artifactsGrant } from './factory-artifacts'
import { advertisedRefs } from './git-pack'
import { BUILD_LIFETIME, BUILD_LIMIT, buildLog, checkout, launchBuild, readSandboxFile, startSandbox, stopSandbox } from './factory-lizard'
import { getGadgetDetail, publishGadget } from './gadget-catalog'
import { gadgetSpecSchema } from './gadget-spec'
import { previewGadgetBuild } from './gadget-runtime'
import { fail } from './cf'
import type { Membership } from './guards'
import { listProjectRepositories, requireProject } from './project-service'

type BuildRow = ProjectBuild & { sandbox: string | null; destination: string; startedAt: string | null }
const columns = 'id, repository_id AS repositoryId, ref, sha, state, destination, sandbox, log, digest, preview_url AS previewUrl, app_revision AS appRevision, published_version AS publishedVersion, created_at AS createdAt, started_at AS startedAt'
const gameOutput = z.object({ files: z.record(z.string(), z.base64()) }).strict()
const webAppOutput = z.object({ format: z.literal('web-v1'), html: z.string().min(1).max(512_000), worker: z.string().min(1).max(512_000) }).strict()
const appOutput = z.union([
  z.object({ spec: gadgetSpecSchema, name: z.string().trim().min(1).max(80).optional(), description: z.string().max(500).optional() }).strict(),
  webAppOutput,
])
const unotResult = z.object({ game: z.string(), digest: z.string(), previewUrl: z.url(), uuid: z.uuid().optional(), version: z.number().int().positive().optional() })
const objectKey = (project: string, build: string) => `factory-builds/${project}/${build}.json`
const targetKey = (project: string) => `factory.build_target:${project}`
const canonicalUnotPreview = /^\/app\/game\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/play$/i

function unotOrigin(env: ZugoidEnv) {
  return env.PARTNER_LOGIN_ORIGIN === 'https://unot.app' ? 'https://unot.app' : 'https://dev.unot.app'
}

export async function buildDestination(env: ZugoidEnv, project: string): Promise<PipelineTarget | undefined> {
  const saved = await readServerSetting(env.DB, targetKey(project))
  if (saved) {
    try { return pipelineTarget.parse(JSON.parse(saved)) }
    catch { fail(409, 'build_config_invalid', 'Project build target is invalid') }
  }
  try { return pipelineTargets.parse(JSON.parse(env.FACTORY_PIPELINE_PROJECTS || '{}'))[project] }
  catch { fail(409, 'build_config_invalid', 'Factory project bindings are invalid') }
}

async function authorizeBuildWrite(env: ZugoidEnv, actor: Membership, project: string, allowAgentPropose = false) {
  if (allowAgentPropose && (actor.authorization.principal.kind === 'agent' || actor.authorization.credential.kind === 'mcp')) {
    const row = await requireProject(env, actor.authorization, project, false)
    authorize(actor.authorization, ServerAction.proposeCode)
    if (!projectPermissionAllowed(actor.authorization, project, Permission.proposeCode)) {
      fail(403, 'project_denied', 'Propose code changes permission is required in this project')
    }
    return row
  }
  return requireProject(env, actor.authorization, project, true)
}

function present({ sandbox: _sandbox, destination: _destination, startedAt: _startedAt, ...row }: BuildRow): ProjectBuild {
  if (row.previewUrl?.startsWith('https://')) {
    const preview = new URL(row.previewUrl)
    const version = preview.searchParams.get('preview')
    if (canonicalUnotPreview.test(preview.pathname) && version && /^v[1-9][0-9]{0,8}$/.test(version))
      return { ...row, gameUuid: preview.pathname.split('/')[3], gameVersion: Number(version.slice(1)) }
  }
  return row
}

function lizardEnv(env: ZugoidEnv) {
  return env.FACTORY_LIZARD_KEY && env.FACTORY_LIZARD_PROJECT ? env : withIntegrations(env)
}

async function runnerConfigured(env: ZugoidEnv) {
  if (!env.FILES) return false
  const runtime = await lizardEnv(env)
  return Boolean(runtime.FACTORY_LIZARD_KEY && runtime.FACTORY_LIZARD_PROJECT)
}

async function configured(env: ZugoidEnv, project: string) {
  return await runnerConfigured(env) && Boolean(await buildDestination(env, project))
}

async function find(env: ZugoidEnv, project: string, build: string) {
  const row = await env.DB.prepare(`SELECT ${columns} FROM project_builds WHERE id=? AND project_id=?`).bind(build, project).first<BuildRow>()
  if (!row) fail(404, 'build_not_found', 'Build not found')
  return row
}

export async function listBuilds(env: ZugoidEnv, actor: Membership, project: string) {
  await requireProject(env, actor.authorization, project)
  const [runner, target, { results }] = await Promise.all([
    runnerConfigured(env),
    buildDestination(env, project),
    env.DB.prepare(`SELECT ${columns} FROM project_builds WHERE project_id=? ORDER BY created_at DESC,id DESC LIMIT 50`).bind(project).all<BuildRow>(),
  ])
  return {
    configured: runner && Boolean(target),
    runnerConfigured: runner,
    target: target ?? null,
    builds: results.map(present),
  }
}

export async function setBuildTarget(env: ZugoidEnv, actor: Membership, project: string, body: unknown) {
  if ((await requireProject(env, actor.authorization, project, true)).archivedAt) fail(409, 'project_archived', 'Restore the project first')
  const { target } = buildTargetInput.parse(body)
  if (target) await writeServerSetting(env.DB, targetKey(project), JSON.stringify(target))
  else await env.DB.prepare('DELETE FROM server_settings WHERE key=?').bind(targetKey(project)).run()
  return { target: await buildDestination(env, project) ?? null }
}

export async function createBuild(env: ZugoidEnv, actor: Membership, project: string, body: unknown, allowAgentPropose = false) {
  if ((await authorizeBuildWrite(env, actor, project, allowAgentPropose)).archivedAt) fail(409, 'project_archived', 'Restore the project first')
  if (!await configured(env, project)) fail(409, 'build_config_missing', 'Configure the project destination, Lizard and private file storage first')
  const input = buildInput.parse(body)
  const repo = (await listProjectRepositories(env, actor.authorization, project)).find(r => r.id === input.repoId && r.provider === 'artifacts')
  if (!repo) fail(404, 'build_repo_missing', 'Select an Artifacts repository attached to this project')
  const grant = await artifactsGrant(env, repo.slug, 'read')
  let refs
  try { refs = await advertisedRefs(grant.remote, grant.token, 'git-upload-pack', fetch, true) }
  finally { await grant.revoke() }
  const commit = refs.get(input.ref + '^{}') ?? refs.get(input.ref)
  if (!commit) fail(404, 'build_ref_missing', 'Git ref not found')
  const id = await enqueueBuild(env, project, repo.id, input.ref, commit)
  if (!id) fail(409, 'build_config_missing', 'Build is unavailable for this project')
  await wakeBuilds(env, project)
  return present(await find(env, project, id))
}

async function wakeBuilds(env: ZugoidEnv, project: string) {
  const runner = env.SERVER_DO.getByName('factory-builds:' + project) as unknown as { runFactoryBuilds(): Promise<void> }
  await runner.runFactoryBuilds()
}

async function enqueueBuild(env: ZugoidEnv, project: string, repository: string, ref: string, commit: string, automatic = false) {
  const target = await buildDestination(env, project)
  if (!target) return null
  const queued = await env.DB.prepare(`INSERT INTO project_builds (id, project_id, repository_id, ref, sha, state, destination, created_at)
    SELECT ?,r.project_id,r.id,?,?,'queued',?,? FROM project_repositories r JOIN projects p ON p.id=r.project_id
    WHERE r.project_id=? AND r.id=? AND p.archived_at IS NULL AND r.provider='artifacts' AND NOT EXISTS (
      SELECT 1 FROM project_builds WHERE project_id=? AND repository_id=? AND ref=? AND sha=? AND destination=?
      AND (state IN ('queued','starting','running') OR ?=1)
    ) RETURNING id`).bind(newId(), ref, commit, JSON.stringify(target), nowIso(), project, repository,
      project, repository, ref, commit, JSON.stringify(target), automatic ? 1 : 0).first<{ id: string }>()
  if (queued) return queued.id
  return (await env.DB.prepare(`SELECT id FROM project_builds WHERE project_id=? AND repository_id=? AND ref=? AND sha=? AND destination=?
    AND state IN ('queued','starting','running')`).bind(project, repository, ref, commit, JSON.stringify(target)).first<{ id: string }>())?.id ?? null
}

/** The Git operation is authoritative. Committed results survive a runner interruption. */
export async function afterArtifactChange(env: ZugoidEnv, source: { repositoryId: string } | { environmentId: string }, ref: string, commit: string) {
  try {
    if (!await runnerConfigured(env)) return
    const by = 'repositoryId' in source ? 'id' : 'environment_id'
    const value = 'repositoryId' in source ? source.repositoryId : source.environmentId
    const row = await env.DB.prepare(`SELECT id, project_id AS project FROM project_repositories WHERE ${by}=? AND provider='artifacts'`)
      .bind(value).first<{ id: string; project: string }>()
    if (!row || !await buildDestination(env, row.project)) return
    const input = buildInput.parse({ repoId: row.id, ref })
    if (await enqueueBuild(env, row.project, input.repoId, input.ref, commit, true)) await wakeBuilds(env, row.project)
  } catch { console.warn('Factory could not enqueue a build after an Artifacts change') }
}

export async function artifactBuildCheck(env: ZugoidEnv, environment: string, branch: string, sha: string) {
  if (!await runnerConfigured(env)) return null
  const repo = await env.DB.prepare("SELECT id,project_id AS project FROM project_repositories WHERE environment_id=? AND provider='artifacts'")
    .bind(environment).first<{ id: string; project: string }>()
  const target = repo ? await buildDestination(env, repo.project) : undefined
  if (!repo || !target) return null
  const row = await env.DB.prepare(`SELECT state,log FROM project_builds WHERE repository_id=? AND ref=? AND sha=?
    AND destination=? ORDER BY created_at DESC,id DESC LIMIT 1`)
    .bind(repo.id, `refs/heads/${branch}`, sha, JSON.stringify(target))
    .first<Pick<ProjectBuild, 'state' | 'log'>>()
  const state = row?.state === 'ready' ? 'success' : row?.state === 'failed' ? 'failure' : 'running'
  const check = { name: 'Factory build', state, url: null }
  return { state, readyForReview: state === 'success', complete: state !== 'running',
    checks: [check], required: [check], log: row?.log, requiredChecksAuthority: 'Project Builds checks the approved commit.' }
}

async function startBuild(env: ZugoidEnv, project: string, id: string) {
  const build = await find(env, project, id)
  if (build.state !== 'queued') return present(build)
  const claim = await env.DB.prepare(`UPDATE project_builds SET state='starting', started_at=? WHERE id=? AND state='queued'
    AND NOT EXISTS (SELECT 1 FROM project_builds WHERE project_id=? AND state IN ('starting','running'))
    RETURNING id`).bind(nowIso(), id, project).first()
  if (!claim) return present(await find(env, project, id))

  let sandbox: string | undefined
  try {
    const repo = await env.DB.prepare(`SELECT r.slug FROM project_repositories r JOIN projects p ON p.id=r.project_id
      WHERE r.project_id=? AND r.id=? AND r.provider='artifacts' AND p.archived_at IS NULL`)
      .bind(project, build.repositoryId).first<{ slug: string }>()
    if (!repo || JSON.stringify(await buildDestination(env, project)) !== build.destination) fail(409, 'build_config_changed', 'Project configuration changed')
    sandbox = await startSandbox(env)
    await env.DB.prepare('UPDATE project_builds SET sandbox=? WHERE id=?').bind(sandbox, id).run()
    const grant = await artifactsGrant(env, repo.slug, 'read')
    try { await checkout(env, sandbox, grant, build.ref, build.sha) }
    finally { await grant.revoke() }
    await launchBuild(env, sandbox)
    await env.DB.prepare("UPDATE project_builds SET state='running' WHERE id=?").bind(id).run()
  } catch {
    await env.DB.prepare("UPDATE project_builds SET state='failed', sandbox=NULL, log=? WHERE id=?").bind('Lizard could not start this build. Check runner configuration and factory.sh.', id).run()
    if (sandbox) await stopSandbox(env, sandbox)
  }
  return present(await find(env, project, id))
}

async function digest(text: string) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return Array.from(new Uint8Array(bytes), n => n.toString(16).padStart(2, '0')).join('')
}

/** Called by the project's alarm, including when its Builds page is closed. */
export async function advanceFactoryBuilds(env: ZugoidEnv, project: string) {
  const build = await env.DB.prepare(`SELECT ${columns} FROM project_builds WHERE project_id=? AND state IN ('queued','starting','running')
    ORDER BY (state='queued'), created_at, id LIMIT 1`).bind(project).first<BuildRow>()
  if (!build) return false
  const runtime = await lizardEnv(env)
  if (build.state === 'queued') await startBuild(runtime, project, build.id)
  else await settleBuild(runtime, build, project)
  return true
}

async function settleBuild(env: ZugoidEnv, build: BuildRow, project: string) {
  const id = build.id
  const sandbox = build.sandbox
  if (build.startedAt && Date.now() - Date.parse(build.startedAt) >= BUILD_LIFETIME) {
    await env.DB.prepare("UPDATE project_builds SET state='failed', log=?, sandbox=NULL WHERE id=? AND state IN ('running','starting')")
      .bind('The build sandbox expired.', id).run()
    if (sandbox) await stopSandbox(env, sandbox)
    return
  }
  if (!sandbox || build.state !== 'running') return
  const exit = await readSandboxFile(env, sandbox, '/tmp/factory-exit', 100)
  if (exit === null) return
  const rawLog = await buildLog(env, sandbox)
  // eslint-disable-next-line no-control-regex -- discard terminal colour escapes and NULs from command output
  let log = rawLog.replace(/\u001b\[[0-9;]*m|\u0000/g, '').slice(-6000)
  let checksum: string | null = null
  if (exit.trim() === '0') {
    try {
      const content = await readSandboxFile(env, sandbox, '/tmp/factory/factory-build.json', BUILD_LIMIT)
      const target = JSON.parse(build.destination) as PipelineTarget
      if (!content || !env.FILES) throw new Error('Missing build output')
      const parsed = JSON.parse(content)
      const output = target.kind === 'unot' ? gameOutput.parse(parsed) : appOutput.parse(parsed)
      const normalized = JSON.stringify(output)
      checksum = target.kind === 'unot' && 'files' in output
        ? await digest(JSON.stringify(Object.entries(output.files).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)))
        : await digest(normalized)
      await trackedFiles(env, [objectKey(project, id)], () => env.FILES!.put(objectKey(project, id), JSON.stringify({ target, output })))
    } catch { checksum = null; log = (log + '\nThe checked build did not produce a valid factory-build.json.').slice(-6000) }
  }
  await env.DB.prepare("UPDATE project_builds SET state=?,log=?,digest=?,sandbox=NULL WHERE id=? AND state='running'")
    .bind(checksum ? 'ready' : 'failed', log, checksum, id).run()
  await stopSandbox(env, sandbox)
}

async function isProjectRelease(env: ZugoidEnv, project: string, build: BuildRow) {
  if (!build.ref.startsWith('refs/tags/')) return false
  return !!await env.DB.prepare('SELECT 1 FROM project_releases WHERE project_id=? AND repository_id=? AND tag=? AND sha=?')
    .bind(project, build.repositoryId, build.ref.slice('refs/tags/'.length), build.sha).first()
}

export async function stageBuild(env: ZugoidEnv, actor: Membership, project: string, id: string, allowAgentPropose = false) {
  await authorizeBuildWrite(env, actor, project, allowAgentPropose)
  const build = await find(env, project, id)
  if (build.state !== 'ready' || !build.digest) fail(409, 'build_not_ready', 'Run the build and wait for its checks first')
  if (build.previewUrl) return present(build)
  const object = await env.FILES?.get(objectKey(project, id))
  if (!object) fail(409, 'build_missing', 'The checked build is unavailable')
  const envelope = await object.json<{ target: PipelineTarget; output: unknown }>()
  const target = await buildDestination(env, project)
  if (JSON.stringify(target) !== JSON.stringify(envelope.target) || !target) fail(409, 'build_target_changed', 'The project target changed. Build again.')

  let url: string
  let revision: number | null = null
  if (target.kind === 'unot') {
    if (!env.FACTORY_UNOT_KEY) fail(409, 'unot_target_missing', 'Connect the studio build credential')
    const origin = unotOrigin(env)
    const payload = gameOutput.parse(envelope.output)
    const response = await fetch(origin + '/internal/factory/heavy', { method: 'POST', redirect: 'manual',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + env.FACTORY_UNOT_KEY },
      body: JSON.stringify({ game: target.game, ...(/^g[a-f0-9]{15}$/.test(target.game) ? { projectId: project } : {}), commit: build.sha, digest: build.digest, files: payload.files,
        release: await isProjectRelease(env, project, build) }),
      signal: AbortSignal.timeout(45_000) })
    if (!response.ok) fail(502, 'unot_target_failed', 'Unot refused the private build')
    const result = unotResult.parse(await response.json())
    const preview = new URL(result.previewUrl)
    const validPath = (canonicalUnotPreview.test(preview.pathname) && /^v[1-9][0-9]*$/.test(preview.searchParams.get('preview') ?? ''))
      || new RegExp(`^/app/game/${target.game}:v[1-9][0-9]*$`).test(preview.pathname)
    if (/^g[a-f0-9]{15}$/.test(target.game) && (!result.uuid || !result.version
      || preview.href !== origin + '/app/game/' + result.uuid + '/play?preview=v' + result.version))
      fail(502, 'unot_target_failed', 'The version does not match the game preview')
    if (result.game !== target.game || result.digest !== build.digest || preview.origin !== origin || !validPath) {
      fail(502, 'unot_target_failed', 'Unot returned an unexpected version')
    }
    url = preview.href
  } else {
    if (actor.authorization.principal.kind !== 'human') fail(403, 'project_denied', 'Staging an App build requires a human session')
    const payload = appOutput.parse(envelope.output)
    if (await digest(JSON.stringify(payload)) !== build.digest) fail(409, 'build_changed', 'The checked build has changed')
    const preview = await previewGadgetBuild(env, actor, target.app, await appBuildInput(env, actor, target.app, payload))
    revision = preview.gadget.version
    url = appPath(target.app) + '&' + new URLSearchParams({ preview: '1', factory: project, build: id })
  }
  await env.DB.prepare('UPDATE project_builds SET preview_url=?,app_revision=? WHERE id=? AND preview_url IS NULL')
    .bind(url, revision, id).run()
  return present(await find(env, project, id))
}

async function appArtifact(env: ZugoidEnv, actor: Membership, project: string, id: string) {
  await requireProject(env, actor.authorization, project)
  const build = await find(env, project, id)
  const target = await buildDestination(env, project)
  if (target?.kind !== 'app' || JSON.stringify(target) !== build.destination || build.state !== 'ready' || build.appRevision === null) {
    fail(409, 'build_not_ready', 'Stage this App build first')
  }
  const object = await env.FILES?.get(objectKey(project, id))
  if (!object) fail(409, 'build_missing', 'The checked build is unavailable')
  const { output } = await object.json<{ output: unknown }>()
  const payload = appOutput.parse(output)
  if (await digest(JSON.stringify(payload)) !== build.digest) fail(409, 'build_changed', 'The checked build has changed')
  return { build, target, payload }
}

export async function previewAppBuild(env: ZugoidEnv, actor: Membership, project: string, id: string) {
  const { build, target, payload } = await appArtifact(env, actor, project, id)
  const preview = await previewGadgetBuild(env, actor, target.app, await appBuildInput(env, actor, target.app, payload))
  if (preview.web && preview.gadget.version !== build.appRevision) fail(409, 'stale_gadget', 'The App draft changed. Stage a new build to preview it.')
  return preview
}

export async function publishAppBuild(env: ZugoidEnv, actor: Membership, project: string, id: string) {
  await requireProject(env, actor.authorization, project, true)
  const { build, target, payload } = await appArtifact(env, actor, project, id)
  if (!await isProjectRelease(env, project, build)) fail(409, 'build_not_release', 'Build a tag created in Project Versions before publishing')
  if (build.publishedVersion) return getGadgetDetail(env, actor, target.app)
  if ('spec' in payload) return publishGadget(env, actor, target.app, build.appRevision!, { id, ...payload })
  const draft = await getGadgetDetail(env, actor, target.app)
  return publishGadget(env, actor, target.app, build.appRevision!, {
    id, spec: draft.draftSpec, web: { projectId: project, buildId: id, digest: build.digest! },
  })
}

async function appBuildInput(env: ZugoidEnv, actor: Membership, app: string, payload: z.infer<typeof appOutput>) {
  if ('spec' in payload) return payload
  if (!env.APP_WORKER_LOADER) fail(409, 'app_loader_missing', 'Connect a Worker Loader to preview a Web App.')
  const draft = await getGadgetDetail(env, actor, app)
  return { spec: draft.draftSpec, web: true, revision: draft.draftRevision }
}

export async function previewWebAppArtifact(env: ZugoidEnv, actor: Membership, app: string, project: string, id: string, version: number) {
  const { build, target, payload } = await appArtifact(env, actor, project, id)
  if (target.app !== app || 'spec' in payload) fail(404, 'not_found', 'Web App build not found')
  const draft = await getGadgetDetail(env, actor, app)
  if (draft.draftRevision !== build.appRevision || version !== draft.draftRevision) fail(409, 'stale_gadget', 'The App draft changed. Stage a new build to preview it.')
  return { payload, spec: draft.draftSpec, authorization: actor.authorization }
}

export async function readPublishedWebArtifact(env: ZugoidEnv, app: string, reference: GadgetWebBuild) {
  const object = await env.FILES?.get(objectKey(reference.projectId, reference.buildId))
  if (!object) fail(409, 'build_missing', 'The published App package is unavailable')
  const envelope = await object.json<{ target: PipelineTarget; output: unknown }>()
  const payload = webAppOutput.parse(envelope.output)
  if (envelope.target?.kind !== 'app' || envelope.target.app !== app || await digest(JSON.stringify(payload)) !== reference.digest) {
    fail(409, 'build_changed', 'The published App package has changed')
  }
  return payload
}
