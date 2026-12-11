import { getServerId } from '../../../../shared/server-id'
import { cf } from '../../../utils/cf'
import { requireMember } from '../../../utils/guards'
import { requireItem } from '../../../utils/item-access'
import { listItemAttachments } from '../../../utils/item-attachments'

export default defineEventHandler(async (event) => {
  const { env } = cf(event)
  const member = await requireMember(event, await getServerId(env.DB))
  const itemId = getRouterParam(event, 'id')!
  await requireItem(env, member.authorization, itemId, false)
  return { attachments: await listItemAttachments(env, itemId) }
})
