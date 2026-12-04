import { requireBrowserAccount } from '../../utils/browser-account'
import { browserSession, browserSessionInput } from '../../utils/browser-session'
import { parseBody } from '../../utils/validate'

export default defineEventHandler(async event => {
  setHeader(event, 'Cache-Control', 'no-store')
  const { env, serverId, member } = await requireBrowserAccount(event)
  return browserSession(env, serverId, member.user.id, parseBody(browserSessionInput, await readBody(event)))
})
