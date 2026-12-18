import { getServerId } from '../../shared/server-id'
import { isGroupMentionMarker } from '../../shared/mentions'
import { and, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm'
import { attachments, channels, customerContacts, customerConversations, customerTelegramMessages, customerWidgetMessages, emailMessages, messageMentions, messagePins, messageReactions, messages, users } from '../../drizzle/schema'
import { CUSTOMER_VISITOR_USER_ID } from '../../shared/customer-widgets'
import { mailAddressList, mailDeliveryUncertain } from '../../shared/mail'
import { readableMailContent } from '../../shared/mail-content'
import { mailMarkdownText } from '../../shared/mail-html'
import type { AttachmentDTO, CustomerDeliveryDTO, MessageDTO, MessageEmailDTO, MessagePinDTO, PublicUser, ReactionDTO } from '../../shared/types'
import type { ZugoidEnv } from '../../workers/env'
import { getDb } from './db'

export function toPublicUser(row: typeof users.$inferSelect): PublicUser {
  return {
    id: row.id,
    kind: row.kind,
    displayName: row.displayName,
    avatarR2Key: row.avatarR2Key,
  }
}

export function attachmentDto(row: Omit<typeof attachments.$inferSelect, 'position'>): AttachmentDTO {
  return {
    id: row.id,
    filename: row.filename,
    contentType: row.contentType,
    sizeBytes: row.sizeBytes,
    width: row.width,
    height: row.height,
    url: `/api/files/${row.id}`,
  }
}

export async function hydrateMessages(env: ZugoidEnv, rows: Array<typeof messages.$inferSelect>, viewerId?: string): Promise<MessageDTO[]> {
  if (!rows.length) return []
  const db = getDb(env.DB)
  const ids = rows.map((r) => r.id)
  const authorIds = [...new Set(rows.map((r) => r.authorId))]
  const replyIds = rows.map((r) => r.replyToId).filter((x): x is string => Boolean(x))
  const channelIds = [...new Set(rows.map(r => r.channelId))]

  // Every lookup depends only on the page's ids, so they travel together as one request to D1.
  const [pinRows, authorRows, mentionRows, roleMentionRows, attRows, replyRows, reactionRows, threadRows, conversationRows, widgetRows, telegramRows, emailRows] = await db.batch([
    db.select().from(messagePins).where(inArray(messagePins.messageId, ids)),
    db.select().from(users).where(inArray(users.id, authorIds)),
    db.select().from(messageMentions).where(and(inArray(messageMentions.messageId, ids), isNull(messageMentions.roleId))),
    // A role mention has a row per Member it reached; the message needs only its Roles.
    db.selectDistinct({ messageId: messageMentions.messageId, roleId: messageMentions.roleId }).from(messageMentions)
      .where(and(inArray(messageMentions.messageId, ids), isNotNull(messageMentions.roleId))),
    db.select().from(attachments).where(inArray(attachments.messageId, [...new Set([...ids, ...replyIds])])).orderBy(attachments.messageId, attachments.position, attachments.createdAt, attachments.id),
    db.select().from(messages).where(inArray(messages.id, replyIds)),
    db.select().from(messageReactions).where(inArray(messageReactions.messageId, ids)),
    // Written out, not bound: the partial index on a Thread's root message needs to see the value.
    db.select({ id: channels.id, parentMessageId: channels.parentMessageId }).from(channels).where(and(sql`${channels.type} = 'thread'`, inArray(channels.parentMessageId, ids))),
    // In a Customer Conversation: who the other side is, and which messages came in or went out.
    db.select({ channelId: customerConversations.channelId, contactName: customerContacts.name }).from(customerConversations)
      .leftJoin(customerContacts, eq(customerContacts.id, customerConversations.contactId)).where(inArray(customerConversations.channelId, channelIds)),
    db.select({ messageId: customerWidgetMessages.messageId, direction: customerWidgetMessages.direction }).from(customerWidgetMessages).where(inArray(customerWidgetMessages.messageId, ids)),
    db.select({ messageId: customerTelegramMessages.messageId, direction: customerTelegramMessages.direction, status: customerTelegramMessages.status })
      .from(customerTelegramMessages).where(inArray(customerTelegramMessages.messageId, ids)),
    db.select().from(emailMessages).where(inArray(emailMessages.messageId, ids)),
  ])
  const conversations = new Map(conversationRows.map(row => [row.channelId, row.contactName ?? 'Unknown']))
  const emails = new Map(emailRows.map(row => [row.messageId, row]))
  const deliveries = new Map<string, CustomerDeliveryDTO>([
    ...widgetRows.map(row => [row.messageId, { direction: row.direction, status: row.direction === 'inbound' ? 'received' : 'sent' }] as const),
    ...telegramRows.map(row => [row.messageId, { direction: row.direction, status: row.status }] as const),
    ...emailRows.map(row => [row.messageId, { direction: row.direction, status: row.deliveryStatus }] as const),
  ])
  const authors = new Map(authorRows.map((u) => [u.id, toPublicUser(u)]))
  // Whoever pinned a message is usually one of its authors; look up the rest.
  const missingPinners = [...new Set(pinRows.map(pin => pin.pinnedBy))].filter(id => !authors.has(id))
  if (missingPinners.length) {
    for (const u of await db.select().from(users).where(inArray(users.id, missingPinners))) authors.set(u.id, toPublicUser(u))
  }
  const pins = new Map<string, MessagePinDTO>()
  for (const pin of pinRows) {
    const pinnedBy = authors.get(pin.pinnedBy)
    if (pinnedBy) pins.set(pin.messageId, { pinnedBy, pinnedAt: pin.pinnedAt })
  }

  const mentions = new Map<string, string[]>()
  for (const m of mentionRows) {
    const list = mentions.get(m.messageId) ?? []
    list.push(m.userId)
    mentions.set(m.messageId, list)
  }

  const roleMentions = new Map<string, string[]>()
  // Group mentions are recorded under markers; the message names only its Roles.
  for (const m of roleMentionRows) if (!isGroupMentionMarker(m.roleId!)) roleMentions.set(m.messageId, [...roleMentions.get(m.messageId) ?? [], m.roleId!])

  const atts = new Map<string, AttachmentDTO[]>()
  for (const a of attRows) {
    if (!a.messageId) continue
    const list = atts.get(a.messageId) ?? []
    list.push(attachmentDto(a))
    atts.set(a.messageId, list)
  }

  const replies = new Map<string, NonNullable<MessageDTO['replyTo']>>()
  for (const r of replyRows) {
    replies.set(r.id, {
      id: r.id,
      authorId: r.authorId,
      content: (r.deletedAt ? '' : r.content).slice(0, 180),
      attachmentCount: r.deletedAt ? 0 : atts.get(r.id)?.length ?? 0,
      deleted: Boolean(r.deletedAt),
    })
  }

  const reactionMap = new Map<string, ReactionDTO[]>()
  for (const r of reactionRows) {
    const list = reactionMap.get(r.messageId) ?? []
    const existing = list.find((x) => x.emoji === r.emoji)
    if (existing) {
      existing.count += 1
      if (viewerId && r.userId === viewerId) existing.me = true
    }
    else {
      list.push({ emoji: r.emoji, count: 1, me: Boolean(viewerId && r.userId === viewerId) })
    }
    reactionMap.set(r.messageId, list)
  }

  const threads = new Map<string, string>()
  for (const t of threadRows) {
    if (t.parentMessageId) threads.set(t.parentMessageId, t.id)
  }

  const serverId = await getServerId(env.DB)
  return rows.map((row) => {
    const email = emails.get(row.id)
    return {
      id: row.id,
      channelId: row.channelId,
      serverId: serverId,
      author: emailAuthor(customerAuthor(authors.get(row.authorId) ?? { id: row.authorId, kind: 'human', displayName: 'Unknown', avatarR2Key: null }, conversations.get(row.channelId)), email),
      content: row.deletedAt ? '' : emailContent(row.content, email),
      replyTo: row.replyToId ? replies.get(row.replyToId) ?? null : null,
      mentions: mentions.get(row.id) ?? [],
      roleMentions: roleMentions.get(row.id) ?? [],
      attachments: row.deletedAt ? [] : atts.get(row.id) ?? [],
      reactions: reactionMap.get(row.id) ?? [],
      pin: pins.get(row.id) ?? null,
      threadId: threads.get(row.id) ?? null,
      editedAt: row.editedAt,
      deletedAt: row.deletedAt,
      createdAt: row.createdAt,
      ...conversations.has(row.channelId) ? { customer: deliveries.get(row.id) ?? { direction: null, status: null } } : {},
      ...(email ? { email: emailDto(email) } : {}),
    }
  })
}

/** The email facts of a message, as Chat and the Mailbox both show them. */
export function emailDto(email: typeof emailMessages.$inferSelect): MessageEmailDTO {
  return {
    direction: email.direction,
    fromAddress: email.fromAddress,
    fromName: email.fromName,
    to: mailAddressList(email.toJson),
    cc: mailAddressList(email.ccJson),
    bcc: mailAddressList(email.bccJson),
    replyTo: mailAddressList(email.replyToJson),
    deliveryStatus: email.deliveryStatus,
    deliveryError: email.deliveryError,
    deliveryUncertain: mailDeliveryUncertain(email),
    ...(email.authVerdict === 'failed' || email.authVerdict === 'unverified' ? { authWarning: email.authVerdict } : {}),
    ...(email.direction === 'inbound' && email.rawR2Key ? { hasOriginal: true } : {}),
    format: email.bodyFormat,
  }
}

/** Message content stays text. The Client requests formatted inbound mail separately. */
function emailContent(content: string, email: typeof emailMessages.$inferSelect | undefined): string {
  if (!email) return content
  if (email.direction === 'inbound') return readableMailContent(content)
  return email.bodyFormat === 'markdown' ? mailMarkdownText(content) : content
}

/** An inbound email's sender carries their name or address, not the synthetic author's. */
function emailAuthor(author: PublicUser, email: typeof emailMessages.$inferSelect | undefined): PublicUser {
  if (!email || email.direction !== 'inbound') return author
  return { ...author, displayName: email.fromName || email.fromAddress }
}

/** Someone outside writes as one synthetic user; in their Conversation they carry their Contact's name. */
export function customerAuthor(author: PublicUser, contactName: string | undefined): PublicUser {
  return contactName !== undefined && author.id === CUSTOMER_VISITOR_USER_ID ? { ...author, displayName: contactName, avatarR2Key: null } : author
}

export async function auditStatement(
  env: ZugoidEnv,
  input: { serverId: string; actorId: string; action: string; targetType: string; targetId: string; meta?: Record<string, unknown>; authorization?: import('../../shared/authorization').AuthorizationContext },
) {
  const { newId, nowIso } = await import('../../shared/ids')
  const { auditAttribution } = await import('../../shared/authorization')
  return env.DB.prepare(
    'INSERT INTO audit_log (id, actor_id, action, target_type, target_id, meta_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
  ).bind(
    newId(),
    input.actorId,
    input.action,
    input.targetType,
    input.targetId,
    JSON.stringify({ ...(input.meta ?? {}), ...(input.authorization ? auditAttribution(input.authorization) : {}) }),
    nowIso(),
  )
}

export async function writeAudit(env: ZugoidEnv, input: Parameters<typeof auditStatement>[1]) {
  await (await auditStatement(env, input)).run()
}
