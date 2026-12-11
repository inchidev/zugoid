import { z } from 'zod'
import { getServerId } from '../../../../../shared/server-id'
import { cf } from '../../../../utils/cf'
import { requireMember } from '../../../../utils/guards'
import { parseBody } from '../../../../utils/validate'
import { attachFromChatFile, attachFromMedia } from '../../../../utils/item-attachments'

const bodySchema = z.union([
  z.object({ mediaId: z.string().min(1).max(200) }),
  z.object({ chatAttachmentId: z.string().min(1).max(200) }),
])

export default defineEventHandler(async (event) => {
  const { env } = cf(event)
  const member = await requireMember(event, await getServerId(env.DB))
  const itemId = getRouterParam(event, 'id')!
  const body = parseBody(bodySchema, await readBody(event))
  const attachment = 'mediaId' in body
    ? await attachFromMedia(env, member, itemId, body.mediaId)
    : await attachFromChatFile(env, member, itemId, body.chatAttachmentId)
  return { attachment }
})
