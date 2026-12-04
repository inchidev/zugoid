import { cf } from '../../../../../../utils/cf'
import { requireMember } from '../../../../../../utils/guards'
import { startMcpConnectionOAuth } from '../../../../../../utils/outbound-mcp'
import { MCP_OAUTH_COOKIE, MCP_OAUTH_COOKIE_AGE } from '../../../../../../utils/outbound-mcp-oauth'

export default defineEventHandler(async event => {
  const actor = await requireMember(event, getRouterParam(event, 'id')!)
  const request = getRequestURL(event)
  const callback = new URL(request.pathname.replace(/\/start$/u, '/callback'), request.origin)
  setHeader(event, 'Cache-Control', 'no-store')
  const browserNonce = crypto.randomUUID()
  const started = await startMcpConnectionOAuth(cf(event).env, actor.authorization, getRouterParam(event, 'connectionId')!,
    browserNonce, callback.href, await readBody(event))
  setCookie(event, MCP_OAUTH_COOKIE, browserNonce, {
    httpOnly: true, secure: callback.protocol === 'https:', sameSite: 'lax',
    path: callback.pathname, maxAge: MCP_OAUTH_COOKIE_AGE,
  })
  return started
})
