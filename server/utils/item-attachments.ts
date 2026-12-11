import { fileStorage } from '../../shared/file-storage'
import { newId, nowIso } from '../../shared/ids'
import { MEDIA_THUMB_BYTES, sniffMediaType } from '../../shared/media'
import type { ItemAttachmentDTO } from '../../shared/data-items'
import type { AuthorizationContext } from '../../shared/authorization'
import type { ZugoidEnv } from '../../workers/env'
import { fail } from './cf'
import { requireChannelAccessForMember, type ServerMembership } from './channel-access'
import { requireItem } from './item-access'
import { requireMediaItem } from './media'
import { requireStorageQuota } from './space-quota'
import { writeAudit } from './messages'

export const ITEM_FILE_MAX_BYTES = 50 * 1024 * 1024

export type ItemAttachmentRow = {
  id: string
  spaceId: string
  itemId: string
  uploaderId: string
  r2Key: string
  thumbR2Key: string | null
  filename: string
  contentType: string
  sizeBytes: number
  width: number | null
  height: number | null
  sourceMediaId: string | null
  createdAt: string
}

const COLUMNS = `id, space_id AS spaceId, item_id AS itemId, uploader_id AS uploaderId, r2_key AS r2Key,
  thumb_r2_key AS thumbR2Key, filename, content_type AS contentType, size_bytes AS sizeBytes,
  width, height, source_media_id AS sourceMediaId, created_at AS createdAt`

const safeName = (name: string) => name.replace(/[^\w.() -]+/gu, '_').replace(/\s+/gu, ' ').trim().slice(0, 120) || 'file'
const keyFor = (serverId: string, spaceId: string, itemId: string, id: string, name: string) =>
  `${serverId}/data/${spaceId}/${itemId}/${id}-${safeName(name).replace(/ /gu, '_')}`

export function itemAttachmentDto(row: Pick<ItemAttachmentRow, 'id' | 'itemId' | 'filename' | 'contentType' | 'sizeBytes' | 'width' | 'height' | 'thumbR2Key' | 'createdAt'>): ItemAttachmentDTO {
  return {
    id: row.id,
    itemId: row.itemId,
    filename: row.filename,
    contentType: row.contentType,
    sizeBytes: row.sizeBytes,
    width: row.width,
    height: row.height,
    url: `/api/item-files/${row.id}`,
    thumbUrl: row.thumbR2Key ? `/api/item-files/${row.id}/thumb` : null,
    createdAt: row.createdAt,
  }
}

export async function listItemAttachments(env: ZugoidEnv, itemId: string): Promise<ItemAttachmentDTO[]> {
  const rows = (await env.DB.prepare(`SELECT ${COLUMNS} FROM item_attachments WHERE item_id = ? ORDER BY created_at DESC`).bind(itemId).all<ItemAttachmentRow>()).results ?? []
  return rows.map(itemAttachmentDto)
}

export async function loadAttachmentsByIds(env: ZugoidEnv, ids: readonly string[]): Promise<Record<string, ItemAttachmentDTO>> {
  const unique = [...new Set(ids.filter(Boolean))]
  const result: Record<string, ItemAttachmentDTO> = {}
  for (let offset = 0; offset < unique.length; offset += 90) {
    const chunk = unique.slice(offset, offset + 90)
    const rows = (await env.DB.prepare(
      `SELECT ${COLUMNS} FROM item_attachments WHERE id IN (${chunk.map(() => '?').join(', ')})`,
    ).bind(...chunk).all<ItemAttachmentRow>()).results ?? []
    for (const row of rows) result[row.id] = itemAttachmentDto(row)
  }
  return result
}

export async function requireItemAttachment(env: ZugoidEnv, auth: AuthorizationContext, id: string, writable = false): Promise<ItemAttachmentRow> {
  const row = await env.DB.prepare(`SELECT ${COLUMNS} FROM item_attachments WHERE id = ?`).bind(id).first<ItemAttachmentRow>()
  if (!row) fail(404, 'not_found', 'Attachment not found')
  await requireItem(env, auth, row.itemId, writable)
  return row
}

function resolveContentType(bytes: Uint8Array, declared: string | undefined): string {
  const sniffed = sniffMediaType(bytes)
  if (sniffed) return sniffed
  if (bytes.byteLength >= 4 && bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46) return 'application/pdf'
  const clean = (declared || '').toLowerCase().split(';')[0]!.trim()
  if (clean === 'text/plain' || clean === 'text/csv' || clean === 'application/json' || clean === 'application/zip' || clean === 'audio/mpeg' || clean === 'audio/mp4' || clean === 'audio/ogg' || clean === 'audio/wav' || clean === 'audio/webm') {
    return clean
  }
  return 'application/octet-stream'
}

export async function uploadItemAttachment(
  env: ZugoidEnv,
  member: ServerMembership,
  itemId: string,
  input: { filename: string; contentType?: string; bytes: Uint8Array; width?: number | null; height?: number | null; sourceMediaId?: string | null },
): Promise<ItemAttachmentDTO> {
  const item = await requireItem(env, member.authorization, itemId, true)
  if (!input.bytes.byteLength) fail(400, 'empty_file', 'File is empty')
  if (input.bytes.byteLength > ITEM_FILE_MAX_BYTES) fail(413, 'too_large', 'File must be under 50 MB')
  await requireStorageQuota(env, item.spaceId, input.bytes.byteLength)

  const id = newId()
  const filename = safeName(input.filename)
  const contentType = resolveContentType(input.bytes, input.contentType)
  const key = keyFor(member.serverId, item.spaceId, item.id, id, filename)
  const now = nowIso()

  await fileStorage(env).put(key, input.bytes, { httpMetadata: { contentType } })
  try {
    await env.DB.prepare(
      `INSERT INTO item_attachments (id, space_id, item_id, uploader_id, r2_key, filename, content_type, size_bytes, width, height, source_media_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(id, item.spaceId, item.id, member.user.id, key, filename, contentType, input.bytes.byteLength, input.width ?? null, input.height ?? null, input.sourceMediaId ?? null, now).run()
  }
  catch (error) {
    await fileStorage(env).delete(key)
    throw error
  }
  await writeAudit(env, {
    serverId: member.serverId,
    actorId: member.user.id,
    action: 'item_attachment.create',
    targetType: 'item',
    targetId: item.id,
    meta: { attachmentId: id, sizeBytes: input.bytes.byteLength, contentType },
    authorization: member.authorization,
  })
  return itemAttachmentDto({
    id, itemId: item.id, filename, contentType, sizeBytes: input.bytes.byteLength,
    width: input.width ?? null, height: input.height ?? null, thumbR2Key: null, createdAt: now,
  })
}

/** Copies a readable Media library item into an Item's own attachment so permissions stay Item-scoped and deletions never break pages. */
export async function attachFromMedia(env: ZugoidEnv, member: ServerMembership, itemId: string, mediaId: string): Promise<ItemAttachmentDTO> {
  const item = await requireItem(env, member.authorization, itemId, true)
  const source = await requireMediaItem(env, member, mediaId, 'read')
  await requireStorageQuota(env, item.spaceId, source.sizeBytes)

  const storage = fileStorage(env)
  const body = await storage.get(source.r2Key)
  if (!body) fail(404, 'not_found', 'Source media file missing')

  const id = newId()
  const key = keyFor(member.serverId, item.spaceId, item.id, id, source.filename)
  const now = nowIso()
  await storage.put(key, body.body, { httpMetadata: { contentType: source.contentType } })

  let thumbKey: string | null = null
  if (source.thumbR2Key) {
    const thumbObj = await storage.get(source.thumbR2Key)
    if (thumbObj) {
      thumbKey = `${key}.thumb`
      await storage.put(thumbKey, thumbObj.body, { httpMetadata: { contentType: 'image/webp' } })
    }
  }

  try {
    await env.DB.prepare(
      `INSERT INTO item_attachments (id, space_id, item_id, uploader_id, r2_key, thumb_r2_key, filename, content_type, size_bytes, width, height, source_media_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(id, item.spaceId, item.id, member.user.id, key, thumbKey, source.filename, source.contentType, source.sizeBytes, source.width, source.height, source.id, now).run()
  }
  catch (error) {
    await storage.delete(key)
    if (thumbKey) await storage.delete(thumbKey)
    throw error
  }
  return itemAttachmentDto({
    id, itemId: item.id, filename: source.filename, contentType: source.contentType, sizeBytes: source.sizeBytes,
    width: source.width, height: source.height, thumbR2Key: thumbKey, createdAt: now,
  })
}

/** Copies a readable Chat attachment into an Item's own attachment. */
export async function attachFromChatFile(env: ZugoidEnv, member: ServerMembership, itemId: string, chatAttachmentId: string): Promise<ItemAttachmentDTO> {
  const item = await requireItem(env, member.authorization, itemId, true)
  const source = await env.DB.prepare(
    `SELECT a.id, a.channel_id AS channelId, a.message_id AS messageId, a.uploader_id AS uploaderId, a.r2_key AS r2Key,
       a.filename, a.content_type AS contentType, a.size_bytes AS sizeBytes, a.width, a.height
     FROM attachments a WHERE a.id = ?`,
  ).bind(chatAttachmentId).first<{
    id: string; channelId: string; messageId: string | null; uploaderId: string; r2Key: string
    filename: string; contentType: string; sizeBytes: number; width: number | null; height: number | null
  }>()
  if (!source) fail(404, 'not_found', 'Chat file not found')
  await requireChannelAccessForMember(env, member, source.channelId)
  if (!source.messageId && source.uploaderId !== member.user.id) fail(404, 'not_found', 'Chat file not found')
  await requireStorageQuota(env, item.spaceId, source.sizeBytes)

  const storage = fileStorage(env)
  const body = await storage.get(source.r2Key)
  if (!body) fail(404, 'not_found', 'Source file missing')

  const id = newId()
  const key = keyFor(member.serverId, item.spaceId, item.id, id, source.filename)
  const now = nowIso()
  await storage.put(key, body.body, { httpMetadata: { contentType: source.contentType } })
  try {
    await env.DB.prepare(
      `INSERT INTO item_attachments (id, space_id, item_id, uploader_id, r2_key, filename, content_type, size_bytes, width, height, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(id, item.spaceId, item.id, member.user.id, key, safeName(source.filename), source.contentType, source.sizeBytes, source.width, source.height, now).run()
  }
  catch (error) {
    await storage.delete(key)
    throw error
  }
  return itemAttachmentDto({
    id, itemId: item.id, filename: safeName(source.filename), contentType: source.contentType, sizeBytes: source.sizeBytes,
    width: source.width, height: source.height, thumbR2Key: null, createdAt: now,
  })
}

export async function setItemAttachmentThumb(env: ZugoidEnv, member: ServerMembership, id: string, bytes: Uint8Array): Promise<{ thumbUrl: string }> {
  const row = await requireItemAttachment(env, member.authorization, id, true)
  const type = sniffMediaType(bytes)
  if (bytes.byteLength > MEDIA_THUMB_BYTES || (type !== 'image/jpeg' && type !== 'image/webp')) {
    fail(400, 'bad_request', 'A preview is a JPEG or WebP under 512 KB')
  }
  const key = `${row.r2Key}.thumb`
  await fileStorage(env).put(key, bytes, { httpMetadata: { contentType: type } })
  await env.DB.prepare('UPDATE item_attachments SET thumb_r2_key = ? WHERE id = ?').bind(key, id).run()
  return { thumbUrl: `/api/item-files/${id}/thumb` }
}

export async function deleteItemAttachment(env: ZugoidEnv, member: ServerMembership, id: string): Promise<void> {
  const row = await requireItemAttachment(env, member.authorization, id, true)
  await env.DB.prepare('DELETE FROM item_attachments WHERE id = ?').bind(id).run()
  await writeAudit(env, {
    serverId: member.serverId,
    actorId: member.user.id,
    action: 'item_attachment.delete',
    targetType: 'item',
    targetId: row.itemId,
    meta: { attachmentId: id, sizeBytes: row.sizeBytes },
    authorization: member.authorization,
  })
}
