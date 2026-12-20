import { authorizeMcpCredential, type AuthorizationContext } from '../../shared/authorization'
import { sha256Hex } from '../../shared/server-settings'
import { fail } from './cf'

// Only this module can mark a context. A regular MCP token never gains project administration.
// Even an opted-in Owner can only initialize the deterministic project for their own request key.
const setup = Symbol('new game project')
type Setup = AuthorizationContext & { [setup]?: string }

export async function stableId(key: string) {
  const hex = await sha256Hex(key)
  return [hex.slice(0, 8), hex.slice(8, 12), '4' + hex.slice(13, 16), '8' + hex.slice(17, 20), hex.slice(20, 32)].join('-')
}

export async function gameSetup(auth: AuthorizationContext, key: string) {
  if (!auth.principal.isOwner || auth.principal.kind !== 'human' || auth.delegation || auth.projectScope)
    fail(403, 'studio_required', 'Create a game as the studio Owner')
  const projectId = await stableId('game:' + auth.serverId + ':' + auth.principal.id + ':' + key)
  const game = 'g' + (await sha256Hex(projectId)).slice(0, 15)
  if (auth.credential.kind === 'session') return { projectId, game, auth }
  if (auth.credential.kind !== 'mcp') fail(403, 'studio_required', 'Use a studio session or MCP')
  for (const scope of ['factory:read', 'factory:write', 'factory:create'] as const) authorizeMcpCredential(auth, scope)
  const scoped: Setup = { ...auth, projectScope: { id: projectId, repositoryId: 'artifacts:game-' + game }, [setup]: projectId }
  return { projectId, game, auth: scoped }
}

export function initializingGame(auth: Setup, projectId?: string) {
  return !!projectId && auth[setup] === projectId && auth.projectScope?.id === projectId
}
