import type { H3Event } from 'h3'
import { requireBrowserAccount } from './browser-account'
import { fail } from './cf'

export async function bookmarkSpace(event: H3Event) {
  const { env, member } = await requireBrowserAccount(event)
  const { spaces } = member.authorization
  if (!spaces?.active) fail(409, 'space_required', 'Choose a Space first')
  return { db: env.DB, spaceId: spaces.active, userId: member.user.id, owner: member.isOwner }
}
