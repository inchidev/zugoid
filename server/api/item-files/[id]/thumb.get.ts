import { getServerId } from '../../../../shared/server-id'
import { cf, fail } from '../../../utils/cf'
import { requireMember } from '../../../utils/guards'
import { requireItemAttachment } from '../../../utils/item-attachments'
import { serveMediaFile } from '../../../utils/media'

export default defineEventHandler(async (event) => {
  const { env } = cf(event)
  const member = await requireMember(event, await getServerId(env.DB))
  const row = await requireItemAttachment(env, member.authorization, getRouterParam(event, 'id')!, false)
  if (!row.thumbR2Key) fail(404, 'not_found', 'Preview not found')
  return serveMediaFile(event, env, row.thumbR2Key, 'image/webp', `${row.filename}.webp`)
})
