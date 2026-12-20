import { getServerId } from '../../../shared/server-id'
import { cf } from '../../utils/cf'
import { requireHumanMember } from '../../utils/guards'
import { factoryOperations, studioAction } from '../../utils/factory-operations'
import { parseBody } from '../../utils/validate'

export default defineEventHandler(async event => {
  setHeader(event, 'Cache-Control', 'private, no-store')
  const { env, waitUntil } = cf(event)
  const actor = await requireHumanMember(event, await getServerId(env.DB))
  return factoryOperations(env, actor, parseBody(studioAction, await readBody(event)), waitUntil)
})
