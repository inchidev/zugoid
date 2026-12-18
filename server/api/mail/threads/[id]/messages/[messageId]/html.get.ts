import { fileStorage } from '~~/shared/file-storage'
import { MAIL_LIMITS } from '~~/shared/mail'
import { cf, fail } from '~~/server/utils/cf'
import { requireMailboxPermission } from '~~/server/utils/server-mail'
import { inboundMailHtml } from '~~/server/utils/inbound-mail-html'

export default defineEventHandler(async (event) => {
  setResponseHeader(event, 'Cache-Control', 'private, no-store')
  const thread = getRouterParam(event, 'id')!
  const message = getRouterParam(event, 'messageId')!
  const access = await requireMailboxPermission(event, thread, 'read')
  if (access.channel.type !== 'conversation') fail(404, 'not_found', 'Email conversation not found')
  const { env } = cf(event)
  const row = await env.DB.prepare(
    `SELECT em.raw_r2_key AS storageKey FROM email_messages em
     JOIN messages m ON m.id = em.message_id AND m.channel_id = em.thread_channel_id
     WHERE em.message_id = ? AND em.thread_channel_id = ? AND em.mailbox_channel_id = ?
       AND em.direction = 'inbound' AND m.deleted_at IS NULL`,
  ).bind(message, thread, access.mailboxId).first<{ storageKey: string | null }>()
  if (!row) fail(404, 'not_found', 'Email not found')
  if (!row.storageKey) return { html: null }
  const file = await fileStorage(env).get(row.storageKey)
  if (!file || file.size > MAIL_LIMITS.rawBytes) return { html: null }
  const raw = await file.arrayBuffer()
  return { html: await inboundMailHtml(raw).catch(() => null) }
})
