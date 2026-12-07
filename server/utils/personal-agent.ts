import type { ZugoidEnv } from '../../workers/env'
import { hasPermission, Permission } from '../../shared/permissions'
import { newId, nowIso } from '../../shared/ids'
import { creationSpaceId, reachableSpaceIds, spaceSql } from '../../shared/spaces'
import { dmPairKey, openPairDm } from './dms'
import type { ServerMembership } from './channel-access'
import { requireMemberQuota } from './space-quota'
import { auditStatement } from './messages'
import { personalAgentExcludedSql } from './personal-agent-access'
import { fail } from './cf'

export function findPersonalAgent(env: ZugoidEnv, memberId: string) {
  return env.DB.prepare(`SELECT p.agent_id AS agentId, sm.space_id AS spaceId
    FROM personal_agents p LEFT JOIN space_members sm ON sm.user_id=p.agent_id
    WHERE p.member_id=?`).bind(memberId).first<{ agentId: string; spaceId: string | null }>()
}

// Adoption changes who can invoke an Agent. Only unused built-in Agents created by this Member
// can be adopted. The same eligibility predicate is checked in the atomic write.
function adoptableAgents(actor: ServerMembership) {
  return `FROM agents a JOIN users u ON u.id=a.user_id JOIN space_members sm ON sm.user_id=u.id
    JOIN space_members own ON own.space_id=sm.space_id AND own.user_id=?1
    JOIN users member ON member.id=own.user_id AND member.kind='human' AND member.status='active'
    JOIN spaces s ON s.id=sm.space_id
    WHERE sm.space_id IN (${spaceSql(actor.authorization)}) AND s.suspended_at IS NULL
      AND a.created_by=?1 AND a.harness='pi' AND a.status='active' AND a.archived_at IS NULL
      AND u.kind='agent' AND u.status='active' AND ${personalAgentExcludedSql('a.user_id')}
      AND NOT EXISTS (SELECT 1 FROM personal_agents WHERE member_id=?1)
      AND NOT EXISTS (SELECT 1 FROM agent_webhooks WHERE agent_id=a.user_id)
      AND NOT EXISTS (SELECT 1 FROM channel_members WHERE user_id=a.user_id)
      AND NOT EXISTS (SELECT 1 FROM agent_runs WHERE agent_id=a.user_id)
      AND NOT EXISTS (SELECT 1 FROM agent_schedules WHERE agent_id=a.user_id)
      AND NOT EXISTS (SELECT 1 FROM grants WHERE agent_id=a.user_id OR member_id=a.user_id)
      AND NOT EXISTS (SELECT 1 FROM tasks WHERE assignee_id=a.user_id)
      AND NOT EXISTS (SELECT 1 FROM customer_sources WHERE first_line_agent_id=a.user_id)
      AND NOT EXISTS (SELECT 1 FROM customer_conversations WHERE assignee_id=a.user_id)
      AND NOT EXISTS (SELECT 1 FROM mcp_access_tokens WHERE subject_id=a.user_id)`
}

export async function personalAgentChoices(env: ZugoidEnv, actor: ServerMembership) {
  if (!hasPermission(actor.perms, Permission.manageAgents)) return []
  return (await env.DB.prepare(`SELECT a.user_id AS id,u.display_name AS name,sm.space_id AS spaceId
    ${adoptableAgents(actor)} ORDER BY u.display_name,a.user_id LIMIT 25`).bind(actor.user.id)
    .all<{ id: string; name: string; spaceId: string }>()).results
}

async function adoptPersonalAgent(env: ZugoidEnv, actor: ServerMembership, agentId: string) {
  if (!hasPermission(actor.perms, Permission.manageAgents)) fail(403, 'forbidden', 'Manage agents is required to adopt an Agent')
  const now = nowIso()
  const [inserted] = await env.DB.batch([
    env.DB.prepare(`INSERT INTO personal_agents(member_id,agent_id) SELECT ?1,a.user_id ${adoptableAgents(actor)}
      AND a.user_id=?2 ON CONFLICT DO NOTHING`).bind(actor.user.id, agentId),
    env.DB.prepare("UPDATE agents SET access='granted',updated_at=? WHERE user_id=? AND changes()=1").bind(now, agentId),
    // The migration to a personal Agent takes effect from the unique relation in the first statement.
    env.DB.prepare(`INSERT INTO audit_log(id,actor_id,action,target_type,target_id,meta_json,created_at)
      SELECT ?,?,'agent.personal.adopt','agent',?,'{}',? WHERE changes()=1`).bind(newId(), actor.user.id, agentId, now),
  ])
  const personal = await findPersonalAgent(env, actor.user.id)
  if (!personal || (!inserted?.meta.changes && personal.agentId !== agentId)) {
    fail(409, 'personal_agent_unavailable', 'This Agent is no longer available for personal use')
  }
  return personal
}

export async function openPersonalAgent(env: ZugoidEnv, actor: ServerMembership, requestedSpaceId?: string, candidateId?: string) {
  const memberId = actor.user.id
  let personal = await findPersonalAgent(env, memberId)
  if (candidateId) {
    if (personal && personal.agentId !== candidateId) fail(409, 'personal_agent_exists', 'You already have a personal Agent')
    personal ??= await adoptPersonalAgent(env, actor, candidateId)
  }
  if (!personal) {
    const spaceId = requestedSpaceId ?? creationSpaceId(actor.authorization)
    if (!spaceId || !reachableSpaceIds(actor.authorization).includes(spaceId)) fail(403, 'space_required', 'Choose a Space for My agent')
    await requireMemberQuota(env, spaceId, 'agent')
    const agentId = newId()
    const now = nowIso()
    const role = await env.DB.prepare("SELECT id FROM roles WHERE key='member'").first<{ id: string }>()
    if (!role) fail(409, 'server_incomplete', 'Member role not found')
    const audit = await auditStatement(env, {
      serverId: actor.serverId, actorId: memberId, action: 'agent.personal.create', targetType: 'agent', targetId: agentId,
    })
    try {
      await env.DB.batch([
        env.DB.prepare(`INSERT INTO users (id,kind,display_name,status,role_id,joined_at,created_at,updated_at)
          VALUES (?,'agent','My agent','active',?,?,?,?)`).bind(agentId, role.id, now, now, now),
        env.DB.prepare(`INSERT INTO agents (user_id,harness,model,instructions,access,created_by,created_at,updated_at)
          VALUES (?,'pi','','You are this member’s personal assistant. Ask before guessing missing details. Keep work within the current conversation and its authorized tools.','granted',?,?,?)`)
          .bind(agentId, memberId, now, now),
        env.DB.prepare('INSERT INTO space_members (space_id,user_id,joined_at) VALUES (?,?,?) ON CONFLICT DO NOTHING').bind(spaceId, agentId, now),
        env.DB.prepare('DELETE FROM space_members WHERE user_id=? AND space_id<>?').bind(agentId, spaceId),
        env.DB.prepare(`INSERT INTO personal_agents (member_id,agent_id)
          VALUES (CASE WHEN EXISTS (
            SELECT 1 FROM users u JOIN space_members sm ON sm.user_id=u.id JOIN spaces s ON s.id=sm.space_id
            WHERE u.id=? AND u.kind='human' AND u.status='active' AND sm.space_id=? AND s.suspended_at IS NULL
          ) THEN ? END,?)`).bind(memberId, spaceId, memberId, agentId),
        audit,
      ])
      personal = { agentId, spaceId }
    }
    catch (error) {
      // The uniqueness constraint rolls back the whole losing batch.
      personal = await findPersonalAgent(env, memberId)
      if (!personal) throw error
    }
  }
  if (!personal.spaceId || !reachableSpaceIds(actor.authorization).includes(personal.spaceId)) {
    fail(403, 'personal_agent_space', 'Your agent is in a Space you can no longer open')
  }
  const channelId = await openPairDm(env, memberId, personal.agentId, personal.spaceId)
  return { ...personal, spaceId: personal.spaceId, channelId }
}

export async function personalAgentChannel(env: ZugoidEnv, memberId: string, agentId: string, spaceId: string) {
  return env.DB.prepare("SELECT id FROM channels WHERE dm_pair_key=? AND type='dm'").bind(dmPairKey(memberId, agentId, spaceId)).first<{ id: string }>()
}
