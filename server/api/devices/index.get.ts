import { getServerId } from '../../../shared/server-id'
import { cf } from '../../utils/cf'
import { listDevices } from '../../utils/devices'
import { requireMember } from '../../utils/guards'

/** The paired computers belonging to the signed-in Member. */
export default defineEventHandler(async (event) => {
  const { env } = cf(event)
  const actor = await requireMember(event, await getServerId(env.DB))
  setHeader(event, 'Cache-Control', 'no-store')
  return { devices: await listDevices(env, actor.user.id) }
})
