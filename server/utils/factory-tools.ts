import { z } from 'zod'
import type { AuthorizationContext } from '../../shared/authorization'
import { Permission } from '../../shared/permissions'
import { projectPermissionAllowed } from '../../shared/project-access'
import { projectGitFlow } from '../../shared/project-factory'
import type { ZugoidEnv } from '../../workers/env'
import type { Membership } from './guards'
import { fail } from './cf'
import { listProjects, requireProject } from './project-service'
import { artifactsHead, commitArtifactsFiles, listArtifactsFiles, projectArtifactsRepository, readArtifactsFile } from './factory-artifacts'
import { buildDestination, createBuild, listBuilds, stageBuild } from './factory-builds'

const projectId = z.string().min(8).max(100)
const ref = z.string().trim().min(1).max(200)
export const factoryRead = z.object({ projectId, path: z.string().min(1).max(200).optional(), ref: ref.optional() }).strict()
export const factoryFiles = z.object({
  projectId, message: z.string().trim().min(1).max(300), expectedSha: z.string().regex(/^[a-f0-9]{40}$/),
  files: z.record(z.string().min(1).max(200), z.string().max(512_000).nullable()), branch: ref.optional(),
}).strict()
export const factoryProject = z.object({ projectId }).strict()
export const factoryBuild = z.object({ projectId, repoId: z.string().min(1).max(100), ref }).strict()
export const factoryStage = z.object({ projectId, buildId: z.string().min(1).max(100) }).strict()

/** The Run mandate narrows, never expands, the caller's project grants. */
export function factoryTools(env: ZugoidEnv, authorization: AuthorizationContext, mandate?: string | null) {
  const actor = { authorization } as Membership
  const external = authorization.credential.kind === 'mcp'
  function permits(id: string) {
    return (!mandate || mandate === id) && projectPermissionAllowed(authorization, id, Permission.proposeCode)
  }
  async function check(id: string) {
    if (!permits(id)) fail(403, 'project_mandate', 'This project is outside the granted Factory projects')
    await requireProject(env, authorization, id)
    const repository = await projectArtifactsRepository(env, id)
    if (!repository || !projectPermissionAllowed(authorization, id, Permission.proposeCode, { kind: 'repositories', id: 'artifacts:' + repository.name }))
      fail(404, 'artifacts_missing', 'No authorized Artifacts repository')
    const target = await buildDestination(env, id)
    if (external && target?.kind !== 'unot') fail(403, 'game_required', 'Select a project with a Unot destination')
    return { repository, target }
  }
  return {
    async list() {
      const projects = (await listProjects(env, authorization)).filter(p => !p.archivedAt && permits(p.id))
      const items = await Promise.all(projects.map(async p => {
        const [repo, target] = await Promise.all([projectArtifactsRepository(env, p.id), buildDestination(env, p.id)])
        if (!repo || (external && target?.kind !== 'unot')
          || !projectPermissionAllowed(authorization, p.id, Permission.proposeCode, { kind: 'repositories', id: 'artifacts:' + repo.name })) return null
        const meta = await env.DB.prepare('SELECT factory_json AS flow FROM projects WHERE id=?').bind(p.id).first<{ flow: string | null }>()
        const flow = projectGitFlow(meta?.flow)
        const branch = flow.merge === 'direct_push' ? repo.baseBranch : flow.branchPrefix + 'work'
        return { id: p.id, name: p.name, description: p.description, repository: { id: repo.id, name: repo.name,
          baseBranch: repo.baseBranch, branch }, target: target ?? null }
      }))
      return { projects: items.filter(item => item !== null) }
    },
    async read(input: z.infer<typeof factoryRead>) {
      const { repository } = await check(input.projectId)
      let branch = input.ref
      if (!branch) {
        const meta = await env.DB.prepare('SELECT factory_json AS flow FROM projects WHERE id=?').bind(input.projectId).first<{ flow: string | null }>()
        const flow = projectGitFlow(meta?.flow)
        const work = flow.branchPrefix + 'work'
        branch = flow.merge !== 'direct_push' && await artifactsHead(env, repository.name, work) ? work : repository.baseBranch
      }
      return input.path ? readArtifactsFile(env, authorization, input.projectId, input.path, branch)
        : listArtifactsFiles(env, authorization, input.projectId, branch)
    },
    async update({ projectId, ...input }: z.infer<typeof factoryFiles>) {
      await check(projectId)
      return commitArtifactsFiles(env, authorization, projectId, input)
    },
    async builds(input: z.infer<typeof factoryProject>) {
      await check(input.projectId)
      return listBuilds(env, actor, input.projectId)
    },
    async build({ projectId, ...input }: z.infer<typeof factoryBuild>) {
      const { repository } = await check(projectId)
      if (repository.id !== input.repoId) fail(403, 'project_mandate', 'Select the attached Artifacts repository')
      return createBuild(env, actor, projectId, input, true)
    },
    async stage(input: z.infer<typeof factoryStage>) {
      await check(input.projectId)
      return stageBuild(env, actor, input.projectId, input.buildId, true)
    },
  }
}
