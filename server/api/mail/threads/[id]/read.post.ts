import { z } from 'zod'
import { mailboxPermission } from '../../../../utils/server-mail'
import { requireChannelAccess } from '../../../../utils/guards'
import { Permission } from '../../../../../shared/permissions'
import { advanceChatRead, chatAttention } from '../../../../../workers/chat-attention'
import { signalChannelRead } from '../../../../../workers/channel-activity'
import { cf, fail } from '../../../../utils/cf'
import { parseBody } from '../../../../utils/validate'

const schema = z.object({ messageId: z.string().min(8).max(80), generation: z.number().int().nonnegative().optional() })

/** Marks a conversation read up to a message. Reading only ever moves forward. */
export default defineEventHandler(async (event) => {
  const id = getRouterParam(event, 'id')!
  const access = mailboxPermission(await requireChannelAccess(event, id, Permission.readMail), 'read')
  if (access.channel.type !== 'conversation') fail(404, 'not_found', 'Email conversation not found')
  const body = parseBody(schema, await readBody(event))
  const { env, waitUntil } = cf(event)
  const found = await env.DB.prepare('SELECT 1 FROM messages WHERE id = ? AND channel_id = ?').bind(body.messageId, id).first()
  if (!found) fail(404, 'not_found', 'Message not found')
  const generation = body.generation ?? (await chatAttention(env.DB, id, access.user.id)).readGeneration
  const result = await advanceChatRead(env.DB, id, access.user.id, body.messageId, new Date().toISOString(), generation).run()
  if (result.meta.changes) waitUntil(signalChannelRead(env, access.user.id, id, body.messageId))
  return { ok: true }
})
