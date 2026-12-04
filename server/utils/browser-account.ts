import type { H3Event } from 'h3'
import { getServerId } from '../../shared/server-id'
import { cf, fail } from './cf'
import { requireMember } from './guards'

export async function requireBrowserAccount(event: H3Event) {
  const { env } = cf(event)
  const serverId = await getServerId(env.DB)
  const member = await requireMember(event, serverId)
  const { principal, credential, delegation } = member.authorization
  if (principal.kind !== 'human' || credential.kind !== 'session' || delegation) {
    fail(403, 'forbidden', 'Open Browser from your own Account')
  }
  return { env, serverId, member }
}

export function browserProfilePrefix(userId: string) {
  return `browser.named-profile.${userId}.`
}
