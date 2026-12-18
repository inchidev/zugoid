import { z } from 'zod'
import { matchSchema, matchVersionSchema, releaseSchema, type AppPackage, type AppRelease } from '../../shared/app-package'
import { studioGameOrigin, UNOT_DRAFT_PROVIDER } from '../../shared/outbound-mcp'
import { fail } from './cf'
import { withMcpClient } from './outbound-mcp-transport'

type Game = z.infer<typeof matchSchema>
type Call = (name: 'game_sdk' | 'create_draft' | 'read_draft' | 'save_draft', args: Record<string, unknown>) => Promise<unknown>
const remote = matchVersionSchema.extend({
  format: z.literal('multiplayer'), title: matchSchema.shape.title,
  playUrl: releaseSchema.shape.playUrl, expiresAt: z.iso.datetime(),
})
const draft = remote.extend({ files: matchSchema.shape.files })

export function unotSession<T>(studioOrigin: string | undefined, token: string, action: (call: Call) => Promise<T>) {
  const headers = { Authorization: 'Bearer ' + token, 'X-Zugoid-Apps': '2' }
  return withMcpClient({ providerId: UNOT_DRAFT_PROVIDER, studioOrigin }, headers, undefined, client => action(async (name, args) => {
    const response = await client.callTool({ name, arguments: args }, { timeout: 35000 })
    if (response.isError || !response.structuredContent)
      fail(409, 'unot_failed', 'Unot could not complete ' + name + '. Check the account, files and current version.')
    const link = z.object({ playUrl: z.unknown().optional() }).parse(response.structuredContent).playUrl
    if (link !== undefined && (typeof link !== 'string' || !link.startsWith(studioGameOrigin(studioOrigin) + '/join#')))
      fail(409, 'unot_verify', 'Unexpected Unot invitation origin')
    return response.structuredContent
  }))
}

export async function loadMatch(call: Call, title: string, id?: string) {
  const starter = await call('game_sdk', { section: 'multiplayer' })
  if (!id) {
    const files = matchSchema.shape.files.strip().parse(z.object({ files: z.unknown() }).parse(starter).files)
    return { game: matchSchema.parse({ format: 'multiplayer', title: title.slice(0, 48), files }) }
  }
  const saved = draft.parse(await call('read_draft', { id }))
  if (saved.id !== id) fail(409, 'unot_conflict', 'Unot returned a different draft')
  return { game: matchSchema.strip().parse(saved), match: matchVersionSchema.parse(saved) }
}

function changed(game: Game, old: Game) {
  return Object.fromEntries(Object.entries(game.files).filter(([key, text]) => old.files[key as keyof Game['files']] !== text))
}

// Unot owns the live Room and the invitation. Only the four SDK files and title leave this Server.
export async function sendMatch(call: Call, game: NonNullable<AppPackage['unot']>, base?: AppRelease['match'], appId?: string) {
  await call('game_sdk', { section: 'multiplayer' })
  let result
  if (base) {
    const old = draft.parse(await call('read_draft', { id: base.id }))
    const files = changed(game, old)
    const same = !Object.keys(files).length && old.title === game.title
    if (old.id !== base.id || (old.version !== base.version && !same))
      fail(409, 'unot_conflict', 'The game changed on Unot. Import the latest version before publishing.')
    result = same && old.playUrl && Date.parse(old.expiresAt) > Date.now() ? old :
      remote.parse(await call('save_draft', { id: base.id, baseVersion: old.version, files, card: { title: game.title } }))
    if (result.id !== base.id) fail(409, 'unot_conflict', 'Unot changed the draft id')
  } else {
    result = remote.parse(await call('create_draft', { ...game, appId }))
  }
  const match = matchVersionSchema.parse(result)
  const saved = draft.parse(await call('read_draft', match))
  const { playUrl, expiresAt } = saved
  if (saved.id !== match.id || saved.version !== match.version || saved.title !== game.title || Object.keys(changed(game, saved)).length ||
    !playUrl?.includes('#' + match.id + '.' + match.version + '.') || Date.parse(expiresAt) <= Date.now())
    fail(409, 'unot_verify', 'Unot did not confirm this exact multiplayer build')
  return { match, playUrl, expiresAt }
}
