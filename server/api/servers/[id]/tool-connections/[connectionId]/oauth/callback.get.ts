import { MCP_OAUTH_RETURN_QUERY } from '../../../../../../../shared/outbound-mcp'
import { cf } from '../../../../../../utils/cf'
import { requireMember } from '../../../../../../utils/guards'
import { completeMcpConnectionOAuth } from '../../../../../../utils/outbound-mcp'
import { MCP_OAUTH_COOKIE } from '../../../../../../utils/outbound-mcp-oauth'

export default defineEventHandler(async event => {
  setHeader(event, 'Cache-Control', 'no-store')
  setHeader(event, 'Referrer-Policy', 'no-referrer')
  const id = getRouterParam(event, 'connectionId')!
  let result = 'failed'
  try {
    const actor = await requireMember(event, getRouterParam(event, 'id')!)
    const browserNonce = getCookie(event, MCP_OAUTH_COOKIE)
    if (browserNonce) {
      const callback = getRequestURL(event)
      const status = await completeMcpConnectionOAuth(cf(event).env, actor.authorization, id, browserNonce, callback)
      deleteCookie(event, MCP_OAUTH_COOKIE, { path: callback.pathname })
      result = status === 'connected' ? id : status
    }
  } catch {
    // Never reflect callback parameters, token responses or provider error text.
  }
  return sendRedirect(event, '/inbox?' + new URLSearchParams({ [MCP_OAUTH_RETURN_QUERY]: result }), 303)
})
