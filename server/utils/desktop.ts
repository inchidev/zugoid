import type { H3Event } from 'h3'
import { creationSpaceId } from '../../shared/spaces'
import { cf, fail } from './cf'
import { requireHumanMember } from './guards'

export async function personalDesktop(event: H3Event) {
  const actor = await requireHumanMember(event, getRouterParam(event, 'id')!)
  const space = creationSpaceId(actor.authorization)
  if (!space) fail(403, 'forbidden', 'Choose a Space first')
  setHeader(event, 'Cache-Control', 'private, no-store')
  // No caller-provided account IDs, even for the Server Owner.
  return { db: cf(event).env.DB, key: 'desktop.v1.' + space + '.' + actor.user.id }
}
