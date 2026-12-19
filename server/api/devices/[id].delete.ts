import { getServerId } from '../../../shared/server-id'
import { cf } from '../../utils/cf'
import { revokeDevice } from '../../utils/devices'
import { requireMember } from '../../utils/guards'

/** Unpair one of the caller's computers; queued commands fail and its token stops working. */
export default defineEventHandler(async (event) => {
  const { env } = cf(event)
  const actor = await requireMember(event, await getServerId(env.DB))
  await revokeDevice(env, actor.user.id, getRouterParam(event, 'id')!)
  setHeader(event, 'Cache-Control', 'no-store')
  return { ok: true }
})
