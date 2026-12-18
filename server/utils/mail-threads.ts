import { mailThreadUnreadSql } from '../../shared/mail'
import { inArray } from 'drizzle-orm'
import { messages } from '../../drizzle/schema'
import { getDb } from './db'
import { hydrateMessages } from './messages'
import type { MailHistoryPageDTO, MailThreadPageDTO } from '../../shared/types'
import type { MailThreadFolder } from '../../shared/paths'
import type { ZugoidEnv } from '../../workers/env'
import { mailThreadDto } from './mail-data'
import { mailStatusFilterSql, mailStatusSql } from '../../workers/customer-records'

export const MAIL_THREAD_PAGE_SIZE = 50

/** Cursor for the next page: the last conversation's sort time and id, newest first. */
export function parseMailCursor(value: unknown): { at: string; id: string } | null {
  if (typeof value !== 'string') return null
  const separator = value.lastIndexOf('|')
  if (separator <= 0) return null
  return { at: value.slice(0, separator), id: value.slice(separator + 1) }
}

const hasInbound = `EXISTS (SELECT 1 FROM email_messages em WHERE em.thread_channel_id = t.channel_id AND em.direction = 'inbound')`
const latestOutgoing = `(SELECT em.message_id FROM email_messages em WHERE em.thread_channel_id = t.channel_id
  AND em.direction = 'outbound' ORDER BY em.created_at DESC, em.message_id DESC LIMIT 1)`
const latestMessage = `(SELECT m.id FROM messages m WHERE m.channel_id = t.channel_id ORDER BY m.created_at DESC, m.id DESC LIMIT 1)`
const regularMail = `cc.status NOT IN ('spam', 'trash')`

/**
 * What each folder lists, like Gmail:
 * - Inbox: conversations in the inbox that someone has written to you in. One you
 *   started appears once it gets a reply.
 * - Sent: conversations with outgoing email, sorted and previewed by their latest outgoing email.
 * - All mail: conversations with incoming or outgoing email, including archived conversations.
 * - Archive, Spam, Trash: conversations moved there.
 */
function folderQuery(folder: MailThreadFolder): { filter: string; sortAt: string } {
  if (folder === 'sent') return { filter: regularMail, sortAt: 'pe.created_at' }
  if (folder === 'all') return { filter: regularMail, sortAt: 'cc.last_message_at' }
  if (folder === 'inbox') return { filter: `${mailStatusFilterSql('cc', 'inbox')} AND ${hasInbound}`, sortAt: 'cc.last_message_at' }
  return { filter: mailStatusFilterSql('cc', folder), sortAt: 'cc.last_message_at' }
}

/** Search text for a folder: trimmed, lowercased and bounded. Empty means no search. */
export function mailSearchTerm(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const term = value.trim().toLowerCase().slice(0, 200)
  return term || null
}

/**
 * Conversations matching a search: the subject, an address or sender name, or the
 * text of any email or internal note in it. The caller has checked mailbox access.
 */
const searchFilter = `(? IS NULL
  OR instr(lower(t.subject), ?) > 0
  OR instr(lower(t.participants_json), ?) > 0
  OR EXISTS (SELECT 1 FROM email_messages em WHERE em.thread_channel_id = t.channel_id
    AND (instr(lower(coalesce(em.from_name, '')), ?) > 0 OR instr(lower(em.from_address), ?) > 0))
  OR EXISTS (SELECT 1 FROM messages m WHERE m.channel_id = t.channel_id
    AND m.deleted_at IS NULL AND instr(lower(m.content), ?) > 0))`

export async function listMailThreads(
  env: ZugoidEnv,
  input: { mailboxId: string; userId: string; folder: MailThreadFolder; before?: unknown; search?: string | null; byContact?: boolean; unreadOnly?: boolean; limit?: number },
): Promise<MailThreadPageDTO> {
  const { filter, sortAt } = folderQuery(input.folder)
  const limit = Math.max(1, Math.min(Math.floor(input.limit ?? MAIL_THREAD_PAGE_SIZE), MAIL_THREAD_PAGE_SIZE))
  const cursor = parseMailCursor(input.before)
  const search = mailSearchTerm(input.search)
  const previewMessage = input.folder === 'sent' ? latestOutgoing : latestMessage
  // Rank matching conversations before pagination, so one contact never straddles two pages.
  const grouped = input.byContact
  const partition = 'PARTITION BY coalesce(contactId, channelId)'
  const rows = await env.DB.prepare(
    `WITH matching AS (
       SELECT t.channel_id as channelId, t.mailbox_channel_id as mailboxChannelId, t.subject, ${mailStatusSql('cc')} as status,
         t.participants_json as participantsJson, ${sortAt} as lastMessageAt,
         ${grouped ? 'cc.contact_id as contactId, c.name as contactName,' : ''}
         p.id as previewId, pe.direction = 'inbound' as previewInbound, pe.body_format = 'markdown' as previewMarkdown,
         ${mailThreadUnreadSql('t', 'r')} as unread
       FROM email_threads t
       JOIN customer_conversations cc ON cc.channel_id = t.channel_id
       ${grouped ? 'LEFT JOIN customer_contacts c ON c.id = cc.contact_id' : ''}
       LEFT JOIN messages p ON p.id = ${previewMessage}
       LEFT JOIN email_messages pe ON pe.message_id = p.id
       LEFT JOIN channel_reads r ON r.channel_id = t.channel_id AND r.user_id = ?
       WHERE t.mailbox_channel_id = ? AND ${filter} AND (${searchFilter} ${grouped ? 'OR instr(lower(c.name), ?) > 0' : ''})
     )${grouped ? `, ranked AS (
       SELECT matching.*, row_number() OVER (${partition} ORDER BY lastMessageAt DESC, channelId DESC) as place,
         sum(unread) OVER (${partition}) as unreadCount
       FROM matching WHERE lastMessageAt IS NOT NULL
     )` : ''}
     SELECT listed.*, coalesce(body.content, '') as preview FROM ${grouped ? 'ranked' : 'matching'} listed
     LEFT JOIN messages body ON body.id = listed.previewId
     WHERE lastMessageAt IS NOT NULL AND ${grouped ? 'place = 1 AND (? = 0 OR unreadCount > 0)' : '(? = 0 OR unread = 1)'}
       AND (? IS NULL OR lastMessageAt < ? OR (lastMessageAt = ? AND channelId < ?))
     ORDER BY lastMessageAt DESC, channelId DESC LIMIT ?`,
  ).bind(
    input.userId, input.mailboxId, ...Array.from({ length: grouped ? 7 : 6 }, () => search), input.unreadOnly ? 1 : 0,
    cursor?.at ?? null, cursor?.at ?? null, cursor?.at ?? null, cursor?.id ?? null,
    limit + 1,
  ).all<Parameters<typeof mailThreadDto>[0]>()
  const results = rows.results || []
  const page = results.slice(0, limit)
  const last = page.at(-1)
  return {
    threads: page.map(mailThreadDto),
    nextCursor: results.length > limit && last ? `${last.lastMessageAt}|${last.channelId}` : null,
  }
}

/** A contact can write to several mailboxes. A grant covers only the selected mailbox.
 * Unlinked mail stays on its own, and Spam and Trash each have a separate history. */
export async function mailContactHistory(env: ZugoidEnv, mailboxId: string, threadId: string, userId: string, before?: string): Promise<MailHistoryPageDTO> {
  const limit = 25
  const { results } = await env.DB.prepare(
    `SELECT m.id, t.subject, coalesce(a.read_generation, 0) as readGeneration,
       (em.direction = 'inbound' AND (r.last_read_message_id IS NULL OR r.last_read_message_id < m.id)) as unread
     FROM customer_conversations focus
     JOIN customer_conversations cc ON cc.source_channel_id = focus.source_channel_id
       AND (focus.channel_id = cc.channel_id OR focus.contact_id = cc.contact_id)
       AND (focus.status = cc.status OR (focus.status NOT IN ('spam', 'trash') AND ${regularMail}))
     JOIN email_threads t ON t.channel_id = cc.channel_id AND t.mailbox_channel_id = focus.source_channel_id
     JOIN channels c ON c.id = cc.channel_id AND c.parent_id = t.mailbox_channel_id
     JOIN messages m ON m.channel_id = t.channel_id
     LEFT JOIN email_messages em ON em.message_id = m.id
     LEFT JOIN channel_attention a ON a.channel_id = t.channel_id AND a.user_id = ?1
     LEFT JOIN channel_reads r ON r.channel_id = t.channel_id AND r.user_id = ?1
     WHERE focus.channel_id = ?2 AND focus.source_channel_id = ?3 AND m.deleted_at IS NULL
       AND (?4 IS NULL OR m.id < ?4)
     ORDER BY m.id DESC LIMIT ?5`,
  ).bind(userId, threadId, mailboxId, before ?? null, limit + 1).all<{ id: string; subject: string; readGeneration: number; unread: number }>()
  const page = results.slice(0, limit)
  if (!page.length) return { messages: [], nextCursor: null }
  const meta = new Map(page.map(row => [row.id, row]))
  const rows = await getDb(env.DB).select().from(messages).where(inArray(messages.id, [...meta.keys()])).orderBy(messages.id)
  const hydrated = await hydrateMessages(env, rows.filter(row => !row.deletedAt), userId)
  return {
    messages: hydrated.map(message => {
      const { subject, readGeneration, unread } = meta.get(message.id)!
      return { ...message, subject, readGeneration, unread: Boolean(unread) }
    }),
    nextCursor: results.length > limit ? page.at(-1)!.id : null,
  }
}
