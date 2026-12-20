import { getServerId } from '../../../shared/server-id'
import { cf } from '../../utils/cf'
import { requireHumanMember } from '../../utils/guards'
import { factoryWorkspace, studioAction } from '../../utils/factory-workspace'
import { parseBody } from '../../utils/validate'

export default defineEventHandler(async event => {
  setHeader(event, 'Cache-Control', 'private, no-store')
  const { env, waitUntil } = cf(event)
  const actor = await requireHumanMember(event, await getServerId(env.DB))
  return factoryWorkspace(env, actor, parseBody(studioAction, await readBody(event)), waitUntil)
})
