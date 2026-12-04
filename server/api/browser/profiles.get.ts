import { defaultBrowserProfile, type BrowserProfile } from '../../../shared/browser'
import { browserProfilePrefix, requireBrowserAccount } from '../../utils/browser-account'

export default defineEventHandler(async (event): Promise<{ profiles: BrowserProfile[] }> => {
  setHeader(event, 'Cache-Control', 'no-store')
  const { env, member } = await requireBrowserAccount(event)
  const prefix = browserProfilePrefix(member.user.id)
  const rows = await env.DB.prepare(
    'SELECT key, value FROM server_settings WHERE substr(key, 1, ?) = ? ORDER BY key',
  ).bind(prefix.length, prefix).all<{ key: string, value: string }>()
  return {
    profiles: [defaultBrowserProfile, ...rows.results.map(({ key, value }) => ({ id: key.slice(prefix.length), name: value }))],
  }
})
