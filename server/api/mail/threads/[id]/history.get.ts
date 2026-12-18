import { requireMailboxPermission } from '../../../../utils/server-mail'
import { cf, fail } from '../../../../utils/cf'
import { mailContactHistory } from '../../../../utils/mail-threads'

export default defineEventHandler(async (event) => {
  const threadId = getRouterParam(event, 'id')!
  const access = await requireMailboxPermission(event, threadId, 'read')
  if (access.channel.type !== 'conversation') fail(404, 'not_found', 'Email conversation not found')
  const before = getQuery(event).before
  return mailContactHistory(cf(event).env, access.mailboxId, threadId, access.user.id, typeof before === 'string' ? before : undefined)
})
