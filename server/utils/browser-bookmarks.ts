import type { H3Event } from 'h3'
import { getServerId } from '../../shared/server-id'
import { cf, fail } from './cf'
import { requireMember } from './guards'

export async function bookmarkSpace(event: H3Event) {
  const { env } = cf(event)
  const member = await requireMember(event, await getServerId(env.DB))
  const { principal, credential, delegation, spaces } = member.authorization
  if (principal.kind !== 'human' || credential.kind !== 'session' || delegation) {
    fail(403, 'forbidden', 'Open Browser from your own Account')
  }
  if (!spaces?.active) fail(409, 'space_required', 'Choose a Space first')
  return { db: env.DB, spaceId: spaces.active, userId: member.user.id, owner: member.isOwner }
}
