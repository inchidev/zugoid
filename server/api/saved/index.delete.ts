import { savedTargetSchema } from '../../../shared/saved-items'
import { getServerId } from '../../../shared/server-id'
import { cf } from '../../utils/cf'
import { requireHumanMember } from '../../utils/guards'
import { removeSavedItem } from '../../utils/saved-items'
import { parseBody } from '../../utils/validate'

export default defineEventHandler(async event => {
  const { env } = cf(event)
  const member = await requireHumanMember(event, await getServerId(env.DB))
  await removeSavedItem(env, member, parseBody(savedTargetSchema, await readBody(event)))
  return { ok: true }
})
