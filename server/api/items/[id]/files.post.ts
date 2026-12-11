import { getServerId } from '../../../../shared/server-id'
import { cf, fail } from '../../../utils/cf'
import { requireMember } from '../../../utils/guards'
import { uploadItemAttachment } from '../../../utils/item-attachments'

export default defineEventHandler(async (event) => {
  const { env } = cf(event)
  const member = await requireMember(event, await getServerId(env.DB))
  const itemId = getRouterParam(event, 'id')!
  const contentTypeHeader = getHeader(event, 'content-type') || ''

  if (contentTypeHeader.includes('multipart/form-data')) {
    const parts = await readMultipartFormData(event)
    const file = parts?.find(part => part.name === 'file' && part.data)
    if (!file || !file.data) fail(400, 'missing_file', 'Send a file in the "file" field')
    const fieldText = (name: string) => parts?.find(part => part.name === name)?.data?.toString('utf8')
    const width = Number(fieldText('width') || '') || null
    const height = Number(fieldText('height') || '') || null
    const attachment = await uploadItemAttachment(env, member, itemId, {
      filename: file.filename || 'file',
      contentType: file.type,
      bytes: new Uint8Array(file.data),
      width,
      height,
    })
    return { attachment }
  }

  const query = getQuery(event)
  const filename = typeof query.filename === 'string' && query.filename.trim() ? query.filename.trim() : 'file'
  const width = Number(query.width || '') || null
  const height = Number(query.height || '') || null
  const raw = await readRawBody(event, false)
  if (!raw || !raw.byteLength) fail(400, 'missing_file', 'File body is empty')
  const attachment = await uploadItemAttachment(env, member, itemId, {
    filename,
    contentType: contentTypeHeader,
    bytes: new Uint8Array(raw),
    width,
    height,
  })
  return { attachment }
})
