import type { ZugoidEnv } from '../../workers/env'
import { fail } from './cf'

export const personalAgentExcludedSql = (agentColumn: string) =>
  `NOT EXISTS (SELECT 1 FROM personal_agents pa WHERE pa.agent_id=${agentColumn})`

export const personalAgentOwnerSql = (agentColumn: string) =>
  `(SELECT member_id FROM personal_agents WHERE agent_id=${agentColumn})`

export async function requireSharedAgent(env: ZugoidEnv, agentId: string) {
  if (await env.DB.prepare('SELECT 1 FROM personal_agents WHERE agent_id=?').bind(agentId).first()) {
    fail(404, 'not_found', 'Agent not found')
  }
}

export async function personalAgentInConversation(env: ZugoidEnv, memberId: string, agentId: string, channelId: string) {
  return Boolean(await env.DB.prepare(`SELECT 1 FROM personal_agents pa
    JOIN channels c ON c.id=?3
    JOIN channels d ON d.id=CASE WHEN c.type='thread' THEN c.parent_id ELSE c.id END
    WHERE pa.member_id=?1 AND pa.agent_id=?2 AND d.type='dm' AND d.dm_kind='pair'
      AND (SELECT count(*) FROM channel_members WHERE channel_id=d.id)=2
      AND EXISTS (SELECT 1 FROM channel_members WHERE channel_id=d.id AND user_id=?1)
      AND EXISTS (SELECT 1 FROM channel_members WHERE channel_id=d.id AND user_id=?2)`)
    .bind(memberId, agentId, channelId).first())
}

/** The HTTP and realtime channel guards apply the same privacy rule. */
export function personalDmAccess(viewerId: string, memberIds: string[], agents: { id: string; personalMemberId: string | null }[]) {
  const agent = agents.find(person => person.personalMemberId)
  const memberId = agent?.personalMemberId
  if (!agent || !memberId) return 'ordinary'
  return memberIds.length === 2 && memberIds.includes(memberId) && (viewerId === agent.id || viewerId === memberId)
    ? 'personal'
    : 'denied'
}
