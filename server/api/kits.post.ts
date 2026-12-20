import { getServerId } from '../../shared/server-id'
import { cf } from '../utils/cf'
import { requireHumanMember } from '../utils/guards'
import { kitOperation } from '../utils/kits'
import { signalMembersChanged } from '../../workers/member-events'
import { signalChannelsChanged } from '../utils/channel-lifecycle'

export default defineEventHandler(async event => {
  setHeader(event, 'Cache-Control', 'private, no-store')
  const { env, waitUntil } = cf(event)
  const actor = await requireHumanMember(event, await getServerId(env.DB))
  const result = await kitOperation(env, actor, await readBody(event))
  if ('installed' in result) {
    waitUntil(signalMembersChanged(env, actor.serverId))
    waitUntil(signalChannelsChanged(env, actor.serverId, {}, [actor.user.id]))
  }
  return result
})
