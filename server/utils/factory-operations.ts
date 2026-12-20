import { factoryImage, factorySearch, inspectReference, referenceLinks, referencePrompt } from './factory-media'
import { linkPreview } from './link-previews'
import { z } from 'zod'
import { channels } from '../../drizzle/schema'
import { nowIso } from '../../shared/ids'
import type { ZugoidEnv } from '../../workers/env'
import { asRpc, fail } from './cf'
import { getDb } from './db'
import type { Membership } from './guards'
import { openDirectMessage, sendChannelMessage } from './message-service'
import { createProject, requireProject } from './project-service'
import { commitArtifactsFiles, createProjectRepository, listArtifactsFiles, projectArtifactsRepository } from './factory-artifacts'
import { buildDestination, listBuilds, setBuildTarget } from './factory-builds'
import { createAgentRun } from './agent-run-service'
import { sha256Hex } from '../../shared/server-settings'
import { pipelineTarget } from '../../shared/factory-builds'
import { factoryTools, factoryRead, factoryFiles } from './factory-tools'

const id = z.uuid()
export const studioAction = z.discriminatedUnion('action', [
  z.object({ action: z.literal('search'), projectId: id, requestId: id, query: z.string().trim().min(1).max(500) }).strict(),
  z.object({ action: z.literal('inspect'), projectId: id, requestId: id, source: z.string().min(1).max(26_666_720), question: z.string().trim().min(1).max(1500).optional() }).strict(),
  z.object({ action: z.literal('image'), projectId: id, requestId: id, prompt: z.string().trim().min(1).max(2000), aspect: z.enum(['1:1', '9:16', '16:9']), webp: z.object({ side: z.number().int().min(64).max(1024), maxBytes: z.number().int().min(4096).max(1000000), removeBorder: z.boolean() }).strict().optional() }).strict(),
  z.object({ action: z.literal('preview'), projectId: id, runId: id, index: z.number().int().min(0).max(2) }).strict(),
  z.object({ action: z.literal('list') }).strict(),
  z.object({ action: z.literal('create'), projectId: id, name: z.string().trim().min(1).max(80),
    repository: z.string().min(1).max(64), files: z.record(z.string(), z.string()), target: pipelineTarget }).strict(),
  z.object({ action: z.literal('builds'), projectId: id }).strict(),
  z.object({ action: z.literal('build'), projectId: id }).strict(),
  factoryRead.extend({ action: z.literal('read') }),
  factoryFiles.omit({ branch: true }).extend({ action: z.literal('update') }),
  z.object({ action: z.literal('stage'), projectId: id, buildId: id }).strict(),
  z.object({ action: z.literal('open'), projectId: id }).strict(),
  z.object({ action: z.literal('cancel'), projectId: id, runId: id }).strict(),
  z.object({ action: z.literal('receipt'), projectId: id, key: id }).strict(),
  z.object({ action: z.literal('thread'), projectId: id, agentName: z.string().min(1).max(100) }).strict(),
  z.object({ action: z.literal('file'), projectId: id, attachmentId: id }).strict(),
  z.object({ action: z.literal('send'), projectId: id, attachmentIds: z.array(id).max(8).optional(), key: id, text: z.string().trim().min(1).max(2000), prompt: z.string().min(1).max(20000), agentName: z.string().min(1).max(100) }).strict(),
])

async function stableId(key: string) {
  const hex = await sha256Hex(key)
  return [hex.slice(0, 8), hex.slice(8, 12), '4' + hex.slice(13, 16), '8' + hex.slice(17, 20), hex.slice(20, 32)].join('-')
}

async function initialize(env: ZugoidEnv, actor: Membership, input: Extract<z.infer<typeof studioAction>, { action: 'create' }>) {
  const { projectId, name, repository, files, target } = input
  const auth = actor.authorization
  const existing = await env.DB.prepare('SELECT id FROM projects WHERE id=?').bind(projectId).first()
  if (!existing) await createProject(env, auth, { name, description: '' }, projectId)
  const project = await requireProject(env, auth, projectId, true)
  const repo = await projectArtifactsRepository(env, projectId)
  const saved = await buildDestination(env, projectId)
  if (project.archivedAt || (repo && repo.name !== repository) || (saved && JSON.stringify(saved) !== JSON.stringify(target)))
    fail(409, 'project_changed', 'Project configuration changed')
  if (!saved) {
    if (!repo) await createProjectRepository(env, auth, projectId, { name: repository })
    const tree = await listArtifactsFiles(env, auth, projectId)
    if (!tree.sha) fail(409, 'no_head', 'Repository unavailable')
    if (tree.files.every(path => path === 'README.md')) {
      await commitArtifactsFiles(env, auth, projectId, { files, expectedSha: tree.sha, message: 'Initialize project' })
    } else {
      // Resume delivery configuration only after an identical initialization.
      if (tree.files.some(path => path !== 'README.md' && !Object.hasOwn(files, path))) fail(409, 'project_changed', 'Review existing files')
      for (const [path, content] of Object.entries(files)) {
        const file = await factoryTools(env, auth, projectId).read({ projectId, path, ref: tree.sha })
        if (!('content' in file) || file.content !== content) fail(409, 'project_changed', 'Review existing files')
      }
    }
    await setBuildTarget(env, actor, projectId, { target })
  }
  return { projectId, target }
}

type Wait = (promise: Promise<unknown>) => void
async function projectThread(env: ZugoidEnv, actor: Membership, project: string, title: string, agentName: string, wait: Wait) {
  const agents = await env.DB.prepare(`SELECT u.id FROM users u JOIN agents a ON a.user_id=u.id
    WHERE u.display_name=? AND u.status='active' AND u.kind='agent' AND a.status='active' AND a.harness='pi' LIMIT 2`).bind(agentName).all<{ id: string }>()
  if (agents.results.length !== 1) fail(409, 'project_agent', 'Select one active Agent')
  const agentId = agents.results[0]!.id
  const { channel } = await openDirectMessage(env, actor, agentId)
  const root = await stableId('root:' + channel.id + ':' + project)
  const thread = await stableId('thread:' + root)
  const parent = await env.DB.prepare("SELECT space_id AS spaceId,visibility FROM channels WHERE id=? AND type='dm'")
    .bind(channel.id).first<{ spaceId: string; visibility: 'server' | 'private' }>()
  if (!parent || !channel.canSend) fail(403, 'project_dm', 'Private conversation unavailable')
  await sendChannelMessage(env, actor, channel.id, { content: title }, wait, root, { notifyAgents: false })
  await getDb(env.DB).insert(channels).values({ id: thread, spaceId: parent.spaceId, type: 'thread', visibility: parent.visibility,
    position: 0, parentId: channel.id, parentMessageId: root, name: title, topic: '', createdAt: nowIso(), updatedAt: nowIso() }).onConflictDoNothing()
  const row = await env.DB.prepare("SELECT id FROM channels WHERE parent_id=? AND parent_message_id=? AND type='thread'")
    .bind(channel.id, root).first<{ id: string }>()
  if (!row) fail(409, 'project_thread', 'Project conversation unavailable')
  return { channelId: row.id, agentId }
}

export async function factoryOperations(env: ZugoidEnv, actor: Membership, input: z.infer<typeof studioAction>, wait: Wait) {
  if (!actor.isOwner || actor.authorization.credential.kind !== 'session' || !env.FACTORY_CODE) fail(403, 'owner_required', 'Factory requires an Owner session')
  const auth = actor.authorization
  if (input.action === 'create') return initialize(env, actor, input)
  if (input.action === 'list') return factoryTools(env, auth).list()
  const { projectId } = input
  const project = await requireProject(env, auth, projectId)
  if (project.archivedAt) fail(409, 'project_archived', 'Restore this project first')
  if ('requestId' in input) {
    const operation = projectId + ':' + actor.user.id + ':' + input.requestId
    if (input.action === 'search') return factorySearch(env, operation, input.query)
    if (input.action === 'inspect') return inspectReference(env, operation, input.source, input.question)
    return factoryImage(env, operation, input.prompt, input.aspect, input.webp)
  }
  if (input.action === 'preview') {
    const row = await env.DB.prepare(`SELECT m.content FROM agent_runs r JOIN messages m ON m.id=r.source_message_id
      WHERE r.id=? AND r.initiated_by=? AND m.author_id=? AND m.deleted_at IS NULL AND r.idempotency_key LIKE 'project:%'
      AND json_extract(r.mandate_json,'$.projectId')=?`).bind(input.runId, actor.user.id, actor.user.id, projectId).first<{ content: string }>()
    const link = row && referenceLinks(env, row.content).links[input.index]
    if (!link || !env.PUBLIC_ORIGIN) fail(404, 'not_found', 'Link unavailable')
    const card = await linkPreview(env, actor, link.url, env.PUBLIC_ORIGIN)
    return card?.kind === 'website' ? { title: card.title, image: card.image } : {}
  }
  const tools = factoryTools(env, auth, projectId)
  if (input.action === 'read') return tools.read(input)
  if (input.action === 'update') {
    const selected = (await tools.list()).projects.find(p => p.id === projectId)
    if (!selected) fail(404, 'not_found', 'Repository unavailable')
    return tools.update({ projectId, expectedSha: input.expectedSha, branch: selected.repository.branch,
      files: input.files, message: input.message })
  }
  if (input.action === 'builds') return tools.builds(input)
  if (input.action === 'build') {
    const repo = await projectArtifactsRepository(env, projectId)
    const tree = await tools.read({ projectId })
    if (!repo || !tree.ref) fail(409, 'no_head', 'No files yet')
    return tools.build({ projectId, repoId: repo.id, ref: 'refs/heads/' + tree.ref })
  }
  if (input.action === 'stage') return factoryTools(env, auth, projectId).stage(input)
  if (input.action === 'cancel') {
    const run = await env.DB.prepare(`SELECT id,status FROM agent_runs WHERE id=? AND initiated_by=? AND idempotency_key LIKE 'project:%'
      AND json_extract(mandate_json,'$.projectId')=?`).bind(input.runId, actor.user.id, projectId).first<{ id: string; status: string }>()
    if (!run || !env.AGENT_RUN_DO) fail(404, 'not_found', 'Run unavailable')
    if (['queued', 'running'].includes(run.status))
      await asRpc<{ cancel: () => Promise<void> }>(env.AGENT_RUN_DO.getByName('run:' + run.id)).cancel()
    return { status: await env.DB.prepare('SELECT status FROM agent_runs WHERE id=?').bind(run.id).first('status') }
  }
  if (input.action === 'receipt') {
    const key = await stableId('message:' + projectId + ':' + actor.user.id + ':' + input.key)
    const receipt = await env.DB.prepare(`SELECT id AS runId,status FROM agent_runs WHERE initiated_by=? AND idempotency_key=?
      AND json_extract(mandate_json,'$.projectId')=?`).bind(actor.user.id, 'project:' + key, projectId).first()
    return { projectId, ...receipt }
  }
  if (input.action === 'thread') {
    const { channelId } = await projectThread(env, actor, projectId, project.name, input.agentName, wait)
    return { channelId }
  }
  if (input.action === 'file') {
    const attachment = await env.DB.prepare(`SELECT a.id,a.content_type AS type,a.filename AS name,a.size_bytes AS size
      FROM attachments a JOIN messages m ON a.message_id=m.id JOIN agent_runs r ON r.source_message_id=m.id
      WHERE a.id=? AND a.uploader_id=? AND m.author_id=? AND m.deleted_at IS NULL AND r.initiated_by=?
        AND r.idempotency_key LIKE 'project:%' AND json_extract(r.mandate_json,'$.projectId')=?`)
      .bind(input.attachmentId, actor.user.id, actor.user.id, actor.user.id, projectId).first()
    if (!attachment) fail(404, 'not_found', 'Attachment unavailable')
    return attachment
  }
  if (input.action === 'send') {
    const { channelId, agentId } = await projectThread(env, actor, projectId, project.name, input.agentName, wait)
    const key = await stableId('message:' + projectId + ':' + actor.user.id + ':' + input.key)
    const { message } = await sendChannelMessage(env, actor, channelId, { content: input.text, attachmentIds: input.attachmentIds }, wait, key, { notifyAgents: false })
    if (!message || message.content !== input.text || JSON.stringify(message.attachments.map(a => a.id).sort()) !== JSON.stringify([...(input.attachmentIds ?? [])].sort())) fail(409, 'changed_message', 'This request already belongs to a different message')
    const previous = await env.DB.prepare('SELECT id AS runId,status FROM agent_runs WHERE initiated_by=? AND idempotency_key=?')
      .bind(actor.user.id, 'project:' + key).first()
    if (previous) return { projectId, ...previous }
    const prompt = await referencePrompt(env, actor.user.id, channelId, key, input.text, input.prompt)
    const run = await createAgentRun(env, auth, { agentId, channelId, toolConnectionIds: [], sourceMessageId: key, idempotencyKey: 'project:' + key, prompt },
      undefined, undefined, projectId)
    return { projectId, runId: run.id, status: run.status }
  }
  const [history, builds] = await Promise.all([
    env.DB.prepare(`SELECT r.id,r.status,m.content AS text,r.result_text AS reply,r.created_at AS createdAt,
      (SELECT json_group_array(json_object('id',a.id,'name',a.filename,'type',a.content_type,'size',a.size_bytes))
        FROM attachments a WHERE a.message_id=m.id AND a.uploader_id=m.author_id ORDER BY a.position) AS files
      FROM agent_runs r JOIN messages m ON m.id=r.source_message_id
      WHERE r.initiated_by=? AND m.author_id=? AND m.deleted_at IS NULL AND r.idempotency_key LIKE 'project:%'
      AND json_extract(r.mandate_json,'$.projectId')=? ORDER BY r.created_at DESC LIMIT 40`)
      .bind(actor.user.id, actor.user.id, projectId).all(),
    listBuilds(env, actor, projectId),
  ])
  return { projectId, name: project.name, turns: history.results.reverse().map(row => ({ ...row, ...referenceLinks(env, String(row.text)), files: JSON.parse(String(row.files)) })), builds: builds.builds.map(({ id, sha, state, previewUrl, digest }) => ({ id, sha, state, previewUrl, digest })) }
}
