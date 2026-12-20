import { newId, nowIso } from '../../shared/ids'
import { compactKit, kitManifest, kitRequest, type KitRef } from '../../shared/kit'
import { compareVersions } from '../../shared/release-version'
import { sha256Hex } from '../../shared/server-settings'
import { creationSpaceId } from '../../shared/spaces'
import type { ZugoidEnv } from '../../workers/env'
import { agentProviderCatalog } from './agent-providers'
import { fail } from './cf'
import { mediaAvailable } from './factory-media'
import type { Membership } from './guards'
import { agentsOf, createResources, reviseResources, type Bindings } from './kit-resources'
import { parseBody } from './validate'

type Revision = { revision: number; version: string; digest: string; manifest: string; bindings: string }
type Product = Pick<KitRef, 'publisher' | 'id'>
const latest = (db: D1Database, space: string, product: Product) => db.prepare(`SELECT revision,version,digest,manifest,bindings
  FROM kit_revisions WHERE space_id=? AND publisher=? AND kit_id=? ORDER BY revision DESC LIMIT 1`)
  .bind(space, product.publisher, product.id).first<Revision>()

function readManifest(raw: string) {
  let parsed: unknown
  try { parsed = JSON.parse(raw) } catch { fail(400, 'invalid_kit', 'Invalid Kit JSON') }
  // Transport uses compact JSON. Reject duplicate keys before trusting the decoded object.
  if (JSON.stringify(parsed) !== compactKit(raw) || new TextEncoder().encode(raw).length > 256 * 1024)
    fail(400, 'invalid_kit', 'Send JSON without duplicate keys or alternate encodings')
  return parseBody(kitManifest, parsed)
}

const ownerSpace = `SELECT 1 FROM server s JOIN users u ON u.id=s.owner_id JOIN space_members m ON m.user_id=u.id
  JOIN spaces p ON p.id=m.space_id WHERE m.space_id=? AND u.id=? AND u.status='active' AND u.kind='human' AND p.suspended_at IS NULL`

export async function kitOperation(env: ZugoidEnv, actor: Membership, body: unknown) {
  const db = env.DB, owner = actor.user.id, space = creationSpaceId(actor.authorization)
  if (!actor.isOwner || actor.user.kind !== 'human' || actor.authorization.credential.kind !== 'session' || actor.authorization.delegation
    || !space || !await db.prepare(ownerSpace).bind(space, owner).first()) fail(403, 'owner_required', 'Choose a Space as the Server Owner')
  const input = parseBody(kitRequest, body)
  if (input.action === 'list') {
    const rows = await db.prepare(`SELECT publisher,kit_id AS id,revision,version,json_extract(bindings,'$.model') AS model
      FROM kit_revisions r WHERE space_id=? AND revision=(SELECT MAX(revision) FROM kit_revisions x
        WHERE x.space_id=r.space_id AND x.publisher=r.publisher AND x.kit_id=r.kit_id) ORDER BY publisher,kit_id`)
      .bind(space).all<Product & { revision: number; version: string; model: string }>()
    return { kits: rows.results }
  }
  if (input.action === 'history') {
    const rows = await db.prepare(`SELECT revision,version,digest,created_at AS createdAt FROM kit_revisions
      WHERE space_id=? AND publisher=? AND kit_id=? ORDER BY revision DESC`).bind(space, input.publisher, input.id).all<Pick<Revision, 'revision' | 'version' | 'digest'>>()
    return { revisions: rows.results }
  }
  if (input.action === 'export') {
    const source = await db.prepare('SELECT manifest FROM kit_revisions WHERE space_id=? AND publisher=? AND kit_id=? AND revision=?')
      .bind(space, input.publisher, input.id, input.revision).first<{ manifest: string }>()
    if (!source) fail(404, 'kit_missing', 'Unknown Kit revision')
    return source
  }

  const { model, activate, rollback } = input
  const kit = readManifest(input.manifest)
  const manifest = compactKit(input.manifest)
  const { publisher, id, version } = kit
  const digest = await sha256Hex(manifest)
  const intent = { server: actor.serverId, space, owner, digest, model, activate, rollback }
  const requestHash = await sha256Hex(JSON.stringify(intent))
  const receipt = async () => {
    if (input.action !== 'apply') return
    const found = await db.prepare('SELECT request_hash AS hash,revision FROM kit_revisions WHERE request_id=?')
      .bind(input.requestId).first<{ hash: string; revision: number }>()
    if (found && found.hash !== requestHash) fail(409, 'kit_request_changed', 'Request ID already used')
    if (found) return { installed: true, digest, revision: found.revision, version }
  }
  const prior = await receipt()
  if (prior) return prior
  const features = kit.requires.features
  if (features.includes('factory-operations-v1') && !env.FACTORY_CODE) fail(409, 'kit_dependency', 'Factory is unavailable')
  if (features.some(f => f !== 'kits.core.v1' && f !== 'factory-operations-v1') && !mediaAvailable(env))
    fail(409, 'kit_dependency', 'A required media provider is unavailable')
  if (!(await agentProviderCatalog(env, { actorId: owner })).models.some(m => m.value === model))
    fail(409, 'model_unavailable', 'Choose a configured model with tools')
  const current = await latest(db, space, kit)
  if (await db.prepare('SELECT 1 FROM kit_revisions WHERE publisher=? AND kit_id=? AND version=? AND digest<>?')
    .bind(publisher, id, version, digest).first()) fail(409, 'kit_version_changed', 'This release has a different digest')
  const revision = current?.revision ?? 0
  const now = nowIso()
  const previous = current && readManifest(current.manifest)
  const older = previous && compareVersions(version, previous.version) < 0
  if (rollback && (!older || !await db.prepare('SELECT 1 FROM kit_revisions WHERE space_id=? AND publisher=? AND kit_id=? AND digest=?')
    .bind(space, publisher, id, digest).first())) fail(409, 'kit_rollback', 'Select a previously installed release')
  if (older && !rollback) fail(409, 'kit_downgrade', 'Confirm rollback to an earlier revision')
  const batch = current && previous
    ? await reviseResources(env, space, previous, kit, JSON.parse(current.bindings) as Bindings, model, now, input.action === 'apply' ? input.requestId : '')
    : await createResources(env, space, owner, kit, model, activate, now)
  const state = batch.changes.some(c => c.action === 'conflict') ? 'conflict'
    : !current ? 'create' : current.digest === digest ? 'current' : rollback ? 'rollback' : 'update'
  const expires = input.action === 'apply' ? input.confirmation.expires : Date.now() + 300_000
  const hash = await sha256Hex(JSON.stringify({ ...intent, revision, expires, snapshot: batch.snapshot }))
  if (input.action === 'plan') return {
    state, active: 'active' in batch ? batch.active : activate, revision, digest, version, space, model, activate, changes: batch.changes,
    inputs: kit.inputs, requestedAccess: kit.requestedAccess, confirmation: { hash, expires },
  }
  if (state === 'current' || state === 'conflict' || input.confirmation.hash !== hash || expires < Date.now() || expires > Date.now() + 300_000)
    fail(409, 'kit_stale', 'Review the current Kit plan')
  // A failed guard violates the NOT NULL revision constraint and rolls the whole D1 batch back.
  const guard = `EXISTS(${ownerSpace})
    AND NOT EXISTS(SELECT 1 FROM kit_revisions WHERE publisher=? AND kit_id=? AND version=? AND digest<>?)
    AND NOT EXISTS(SELECT 1 FROM spaces s WHERE s.id=? AND s.agent_limit IS NOT NULL AND s.agent_limit <
      ? + (SELECT COUNT(*) FROM space_members m JOIN users u ON u.id=m.user_id WHERE m.space_id=s.id AND u.kind='agent'))`
  try {
    await db.batch([
      db.prepare(`INSERT INTO kit_revisions(space_id,publisher,kit_id,revision,version,digest,manifest,bindings,actor_id,request_id,request_hash,created_at)
        VALUES(?,?,?,CASE WHEN ${guard} THEN ? END,?,?,?,?,?,?,?,?)`).bind(space, publisher, id,
        space, owner, publisher, id, version, digest, space, current ? 0 : agentsOf(kit).length,
        revision + 1, version, digest, manifest, JSON.stringify(batch.bindings), owner, input.requestId, requestHash, now),
      ...batch.writes,
      db.prepare(`INSERT INTO audit_log(id,space_id,actor_id,action,target_type,target_id,meta_json,created_at)
        VALUES(?,?,?,'kit.install','kit',?,?,?)`).bind(newId(), space, owner, publisher + '/' + id, JSON.stringify({ version, digest, revision: revision + 1, activate }), now),
    ])
  } catch (error) {
    const replay = await receipt()
    if (replay) return replay
    if (/constraint/i.test(String(error))) fail(409, 'kit_stale', 'Review the current Kit plan')
    throw error
  }
  return { installed: true, digest, revision: revision + 1, version }
}

/** Resolve in the already authorized Project's Space. Names and other Spaces never select an Agent. */
export async function projectKitAgent(env: ZugoidEnv, project: string, ref: KitRef) {
  const row = await env.DB.prepare('SELECT space_id AS space FROM projects WHERE id=?').bind(project).first<{ space: string }>()
  const kit = row && await latest(env.DB, row.space, ref)
  const resource = kit && readManifest(kit.manifest).resources.find(r => r.key === ref.key)
  if (!kit || !row || resource?.kind !== 'agent') fail(409, 'kit_missing', 'Install the required Kit in this Space')
  const { ids } = JSON.parse(kit.bindings) as Bindings
  const agent = await env.DB.prepare(`SELECT a.user_id AS id FROM agents a JOIN users u ON u.id=a.user_id
    JOIN space_members m ON m.user_id=u.id WHERE m.space_id=? AND u.id=? AND u.role_id=? AND u.kind='agent'
    AND u.status='active' AND a.status='active' AND a.harness='pi' AND a.archived_at IS NULL AND a.access='granted'
    AND NOT EXISTS (SELECT 1 FROM agent_webhooks WHERE agent_id=u.id)`)
    .bind(row.space, ids[ref.key]!, ids[resource.roleRef]!).first<{ id: string }>()
  if (!agent) fail(409, 'kit_agent_unavailable', 'The installed Agent is unavailable')
  return agent.id
}
