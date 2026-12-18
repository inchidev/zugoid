import { appPath } from '../../../../shared/paths'
import { getServerId } from '../../../../shared/server-id'
import { cf } from '../../../utils/cf'
import { requireHumanMember } from '../../../utils/guards'
import { managedApp } from '../../../utils/app-releases'
import { gameAuth } from '../../../utils/app-unot-auth'

export default defineEventHandler(async event => {
  setHeader(event, 'Cache-Control', 'no-store')
  setHeader(event, 'Referrer-Policy', 'no-referrer')
  const id = getRouterParam(event, 'id')!
  const { env } = cf(event)
  const actor = await requireHumanMember(event, await getServerId(env.DB))
  const app = await managedApp(env, actor, id)
  const ok = await gameAuth(event, actor, id, app.spaceId).finish(getRequestURL(event)).catch(() => false)
  return sendRedirect(event, appPath(id, true) + '&unot=' + (ok ? 'connected' : 'failed'), 303)
})
