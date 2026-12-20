import { newId } from '../../shared/ids'
import type { KitManifest } from '../../shared/kit'
import { Permission } from '../../shared/permissions'
import type { ZugoidEnv } from '../../workers/env'
import { fail } from './cf'
import { assertAgentNameAvailable, visibleKey } from './member-names'
import { requireMemberQuota } from './space-quota'

export type Bindings = { ids: Record<string, string>; model: string }
export type KitChange = { key: string; field: string; action: 'create' | 'update' | 'keep' | 'conflict' }
export type KitBatch = { bindings: Bindings; changes: KitChange[]; writes: D1PreparedStatement[]; snapshot: unknown[] }
export const agentsOf = (kit: KitManifest) => kit.resources.filter(r => r.kind === 'agent')
const channelsOf = (kit: KitManifest) => kit.resources.filter(r => r.kind === 'channel')

export async function createResources(env: ZugoidEnv, space: string, owner: string, kit: KitManifest, model: string, activate: boolean, now: string): Promise<KitBatch> {
  const db = env.DB
  const ids: Record<string, string> = Object.fromEntries([...kit.inputs, ...kit.resources].map(r => [r.key, newId()]))
  const writes: D1PreparedStatement[] = []
  const agents = agentsOf(kit)
  await requireMemberQuota(env, space, 'agent')
  const seats = await db.prepare(`SELECT agent_limit AS quota, (SELECT COUNT(*) FROM space_members m JOIN users u ON u.id=m.user_id
    WHERE m.space_id=s.id AND u.kind='agent') AS used FROM spaces s WHERE id=?`).bind(space).first<{ quota: number | null; used: number }>()
  if (!seats || (seats.quota !== null && seats.used + agents.length > seats.quota)) fail(429, 'space_quota', 'Not enough Agent seats')
  if (new Set(agents.map(a => visibleKey(a.name))).size !== agents.length) fail(409, 'name_taken', 'Choose distinct Agent names')
  for (const role of kit.inputs) {
    if (role.kind !== 'localRole') continue
    const id = ids[role.key]!
    const name = 'Kit ' + role.key.slice(0, 23) + ' ' + id.slice(-10)
    const mask = role.permissions.reduce((sum, p) => sum | Permission[p], 0)
    // Never bind an existing Role by name. Each managed Role gets exactly its own Policy.
    writes.push(
      db.prepare(`INSERT INTO roles(id,key,name,permissions_bitmask,position,created_at,updated_at)
        SELECT ?,?,?,0,COALESCE(MAX(position),0)+1,?,? FROM roles`).bind(id, 'custom:' + id, name, now, now),
      db.prepare('INSERT INTO project_policies(id,name,permissions_bitmask,created_by,created_at,updated_at) VALUES(?,?,?,?,?,?)').bind(id, name, mask, owner, now, now),
      db.prepare('INSERT INTO role_policies(role_id,policy_id) VALUES(?,?)').bind(id, id),
    )
  }
  for (const agent of agents) {
    await assertAgentNameAvailable(env, agent.name)
    const id = ids[agent.key]!
    writes.push(
      db.prepare(`INSERT INTO users(id,kind,display_name,status,role_id,joined_at,created_at,updated_at)
        VALUES(?,'agent',CASE WHEN NOT EXISTS(SELECT 1 FROM users WHERE status<>'removed' AND display_name=? COLLATE NOCASE) THEN ? END,'active',?,?,?,?)`)
        .bind(id, agent.name, agent.name, ids[agent.roleRef]!, now, now, now),
      db.prepare(`INSERT INTO agents(user_id,harness,model,instructions,status,access,created_by,created_at,updated_at)
        VALUES(?,'pi',?,?,?,'granted',?,?,?)`).bind(id, model, agent.instructions, activate ? 'active' : 'paused', owner, now, now),
      db.prepare('INSERT OR IGNORE INTO space_members(space_id,user_id,joined_at) VALUES(?,?,?)').bind(space, id, now),
      db.prepare('DELETE FROM space_members WHERE user_id=? AND space_id<>?').bind(id, space),
    )
  }
  for (const channel of channelsOf(kit)) {
    const id = ids[channel.key]!
    if (await db.prepare("SELECT 1 FROM channels WHERE space_id=? AND type='text' AND name=?").bind(space, channel.name).first())
      fail(409, 'name_taken', 'Private channel name already in use')
    writes.push(db.prepare(`INSERT INTO channels(id,space_id,name,topic,type,visibility,position,created_by,created_at,updated_at)
      SELECT ?,?,CASE WHEN COUNT(CASE WHEN name=? THEN 1 END)=0 THEN ? END,?,'text','private',COALESCE(MAX(position),0)+1,?,?,?
      FROM channels WHERE space_id=? AND type='text'`).bind(id, space, channel.name, channel.name, channel.topic, owner, now, now, space))
    const members = kit.requestedAccess.filter(a => a.targetRef === channel.key).map(a => ids[a.subjectRef]!)
    for (const user of [owner, ...members]) writes.push(db.prepare('INSERT INTO channel_members(channel_id,user_id,joined_at) VALUES(?,?,?)').bind(id, user, now))
  }
  return { bindings: { ids, model }, changes: kit.resources.map(r => ({ key: r.key, field: r.kind, action: 'create' })), writes, snapshot: [seats] }
}

function graph(kit: KitManifest) {
  return JSON.stringify([kit.inputs, kit.requestedAccess, kit.resources.map(r =>
    r.kind === 'agent' ? [r.key, r.kind, r.roleRef, r.modelRef] : [r.key, r.kind])])
}

export async function reviseResources(env: ZugoidEnv, space: string, before: KitManifest, kit: KitManifest,
  bindings: Bindings, model: string, now: string, requestId: string): Promise<KitBatch & { active: boolean }> {
  if (graph(before) !== graph(kit) || bindings.model !== model)
    fail(409, 'kit_bindings_changed', 'Changes to resource bindings or permissions require a separate Kit')
  const { ids } = bindings
  const db = env.DB
  const changes: KitChange[] = [], snapshot: unknown[] = [], writes: D1PreparedStatement[] = []
  let active = true
  // Recheck every live projection inside the same transaction as its writes.
  const guard = (sql: string, args: (string | number)[]) => writes.push(db.prepare(`UPDATE kit_revisions SET revision=NULL
    WHERE request_id=? AND NOT EXISTS(${sql})`).bind(requestId, ...args))
  function merge(key: string, field: string, base: string, live: string, next: string) {
    if (live === next) return live
    const action = next === base ? 'keep' : live === base ? 'update' : 'conflict'
    changes.push({ key, field, action })
    return action === 'update' ? next : live
  }
  const names = new Set<string>()
  for (const resource of kit.resources) {
    const key = resource.key, id = ids[key]!
    const base = before.resources.find(r => r.key === key)!
    if (base.kind === 'agent' && resource.kind === 'agent') {
      const role = kit.inputs.find(i => i.key === resource.roleRef)!
      if (role.kind !== 'localRole') fail(409, 'kit_binding', 'Missing Role')
      const args = [id, space, ids[role.key]!, role.permissions.reduce((mask, p) => mask | Permission[p], 0), model]
      const sql = `SELECT u.display_name AS name,a.instructions,a.status FROM agents a
        JOIN users u ON u.id=a.user_id JOIN roles r ON r.id=u.role_id JOIN space_members m ON m.user_id=u.id
        JOIN role_policies rp ON rp.role_id=r.id AND rp.policy_id=r.id
        WHERE a.user_id=? AND m.space_id=? AND r.id=? AND r.permissions_bitmask=? AND a.model=?
        AND u.kind='agent' AND u.status='active' AND a.archived_at IS NULL AND a.access='granted' AND a.harness='pi'
        AND NOT EXISTS (SELECT 1 FROM agent_webhooks WHERE agent_id=a.user_id)`
      const live = await db.prepare(sql).bind(...args).first<{ name: string; instructions: string; status: string }>()
      if (!live) fail(409, 'kit_agent_changed', 'The installed Agent or its access has changed')
      active &&= live.status === 'active'
      snapshot.push(live)
      guard(sql + ' AND u.display_name=? AND a.instructions=? AND a.status=?', [...args, live.name, live.instructions, live.status])
      const name = merge(key, 'name', base.name, live.name, resource.name)
      const instructions = merge(key, 'instructions', base.instructions, live.instructions, resource.instructions)
      if (names.has(visibleKey(name))) fail(409, 'name_taken', 'Duplicate Agent name')
      names.add(visibleKey(name))
      if (name !== live.name) {
        await assertAgentNameAvailable(env, name, id)
        writes.push(db.prepare('UPDATE users SET display_name=?,updated_at=? WHERE id=?').bind(name, now, id))
      }
      if (instructions !== live.instructions)
        writes.push(db.prepare('UPDATE agents SET instructions=?,updated_at=? WHERE user_id=?').bind(instructions, now, id))
    } else if (base.kind === 'channel' && resource.kind === 'channel') {
      const members = kit.requestedAccess.filter(a => a.targetRef === key).map(a => ids[a.subjectRef]!)
      const sql = `SELECT name,topic FROM channels WHERE id=? AND space_id=? AND type='text' AND visibility='private'
        AND (SELECT COUNT(*) FROM channel_members WHERE channel_id=channels.id AND user_id IN (SELECT value FROM json_each(?)))=?`
      const args = [id, space, JSON.stringify(members), members.length]
      const live = await db.prepare(sql).bind(...args).first<{ name: string; topic: string }>()
      if (!live) fail(409, 'kit_channel_changed', 'The private channel or its membership has changed')
      snapshot.push(live)
      guard(sql + ' AND name=? AND topic=?', [...args, live.name, live.topic])
      const name = merge(key, 'name', base.name, live.name, resource.name)
      const topic = merge(key, 'topic', base.topic, live.topic, resource.topic)
      if (name !== live.name && await db.prepare("SELECT 1 FROM channels WHERE space_id=? AND type='text' AND name=?").bind(space, name).first())
        fail(409, 'name_taken', 'Channel name already in use')
      if (name !== live.name || topic !== live.topic)
        writes.push(db.prepare('UPDATE channels SET name=?,topic=?,updated_at=? WHERE id=?').bind(name, topic, now, id))
    }
  }
  return { bindings, writes, changes, snapshot, active }
}
