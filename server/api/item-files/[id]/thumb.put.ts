import { getServerId } from '../../../../shared/server-id'
import { cf, fail } from '../../../utils/cf'
import { requireMember } from '../../../utils/guards'
import { setItemAttachmentThumb } from '../../../utils/item-attachments'

export default defineEventHandler(async (event) => {
  const { env } = cf(event)
  const member = await requireMember(event, await getServerId(env.DB))
  const raw = await readRawBody(event, false)
  if (!raw || !raw.byteLength) fail(400, 'missing_thumb', 'Preview body is empty')
  return setItemAttachmentThumb(env, member, getRouterParam(event, 'id')!, new Uint8Array(raw))
})
