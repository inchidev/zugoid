import { getServerId } from '../../../shared/server-id'
import { cf } from '../../utils/cf'
import { requireMember } from '../../utils/guards'
import { deleteItemAttachment } from '../../utils/item-attachments'

export default defineEventHandler(async (event) => {
  const { env } = cf(event)
  const member = await requireMember(event, await getServerId(env.DB))
  await deleteItemAttachment(env, member, getRouterParam(event, 'id')!)
  return { ok: true }
})
