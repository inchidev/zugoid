import { deleteCookie, getCookie, setCookie, type H3Event } from 'h3'
import { decryptSecret, encryptSecret } from '../../shared/encrypted-secret'
import { outboundMcpProviders, UNOT_DRAFT_PROVIDER, unotDraftOrigin } from '../../shared/outbound-mcp'
import type { GadgetActor } from './gadget-catalog'
import { cf, fail } from './cf'
import { beginMcpOAuth, exchangeMcpOAuth, MCP_OAUTH_COOKIE_AGE } from './outbound-mcp-oauth'
import { allowedServerOrigins } from './server-origins'
import { studioAppToken } from './outbound-mcp'

const nonce = 'zugoid-app-unot-state'
const cookie = 'zugoid-app-unot'
const endpoint = outboundMcpProviders.find(p => p.id === UNOT_DRAFT_PROVIDER)!.endpoint

export function gameAuth(event: H3Event, actor: GadgetActor, app: string, space: string) {
  const { env } = cf(event)
  const path = '/api/gadgets/' + encodeURIComponent(app) + '/'
  const options = { path, httpOnly: true, secure: true, sameSite: 'lax' as const }
  const id = ['apps', actor.serverId, app, actor.user.id, actor.authorization.credential.id].join(':')
  const row = { id, serverId: actor.serverId, revision: 1, endpoint }
  const studio = unotDraftOrigin(env.PUBLIC_ORIGIN)
  async function publicOrigin(url: URL) {
    // TLS may terminate at the proxy. Redirect only to a configured HTTPS
    // origin on the same host so the browser keeps the state cookie.
    const origin = 'https://' + url.host
    if (!(await allowedServerOrigins(env)).includes(origin))
      fail(409, 'unot_https', 'Open this Server over HTTPS for Unot sign-in')
    return origin
  }
  async function token(): Promise<string | null> {
    if (studio) return studioAppToken(env, actor.authorization, space)
    const value = getCookie(event, cookie)
    if (!value || !env.AUTH_SECRET) return null
    try {
      const grant = JSON.parse(await decryptSecret(env.AUTH_SECRET, id, JSON.parse(value)))
      if (grant.expires > Date.now()) return grant.token
    } catch { /* Another browser session or a rotated Server secret. */ }
    return null
  }
  return {
    studio, token,
    disconnect() { deleteCookie(event, cookie, { path }) },
    async start(url: URL) {
      if (studio) fail(409, 'studio_auth', 'Use the studio connection')
      const origin = await publicOrigin(url)
      const binding = crypto.randomUUID()
      const result = await beginMcpOAuth(env, row, binding, origin + path + 'unot',
        { scopes: 'drafts:read drafts:write', issuer: '' }, null)
      setCookie(event, nonce, binding, { ...options, maxAge: MCP_OAUTH_COOKIE_AGE })
      return result
    },
    async finish(url: URL) {
      const binding = getCookie(event, nonce)
      if (!binding || studio) return false
      deleteCookie(event, nonce, { path })
      const callback = new URL(await publicOrigin(url) + path + 'unot' + url.search)
      const grant = await exchangeMcpOAuth(env, row, binding, callback)
      if (grant === 'declined') return false
      // Keep only a short-lived encrypted access grant in this browser. Never give it to the iframe.
      const expires = Math.min(grant.expiresAt ?? Infinity, Date.now() + 3600000)
      const value = await encryptSecret(env.AUTH_SECRET!, id, JSON.stringify({ expires, token: grant.accessToken }))
      setCookie(event, cookie, JSON.stringify(value), { ...options, maxAge: Math.floor((expires - Date.now()) / 1000) })
      return true
    },
  }
}
