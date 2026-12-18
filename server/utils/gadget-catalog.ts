import { sendMatch, unotSession } from './app-unot'
import { appMigrations, readAppPackage } from './app-releases'
import { authorizeResource, authorize, AuthorizationError, ServerAction, type AuthorizationContext } from '../../shared/authorization'
import { emptyGadgetSpec, type GadgetDetailDTO, type GadgetListDTO, type GadgetSpec, type GadgetSummaryDTO, type GadgetWebBuild } from '../../shared/gadgets'
import { newId, nowIso } from '../../shared/ids'
import { Permission } from '../../shared/permissions'
import { creationSpaceId, spaceResourceDenied, spaceSql } from '../../shared/spaces'
import type { ZugoidEnv } from '../../workers/env'
import { fail } from './cf'
import { parseGadgetSpec, validateGadgetSpec } from './gadget-spec'
import { writeAudit } from './messages'

export type GadgetRow = GadgetSummaryDTO & { draftSpecJson: string; spaceId: string }
/** Who manages or opens Apps: a signed-in Member, or an Agent within its Run's authority. */
export type GadgetActor = { user: { id: string }; serverId: string; roleId: string; authorization: AuthorizationContext }

export function canManageGadgets(actor: GadgetActor): boolean {
  return allowed(actor, ServerAction.manageGadgets) && allowed(actor, ServerAction.manageData)
}

function allowed(actor: GadgetActor, action: ServerAction): boolean {
  try { authorize(actor.authorization, action); return true }
  catch (error) { if (error instanceof AuthorizationError) return false; throw error }
}

export function canUseGadgets(actor: GadgetActor): boolean {
  return canManageGadgets(actor)
    || allowed(actor, ServerAction.useGadgets)
    || allowed(actor, ServerAction.manageGadgets)
}

function summary(row: GadgetRow): GadgetSummaryDTO {
  const { draftSpecJson: _draftSpecJson, spaceId: _spaceId, ...value } = row
  return value
}

function selectGadgetSql(where = ''): string {
  return `SELECT id, space_id as spaceId, name, description, position, draft_spec_json as draftSpecJson,
    draft_revision as draftRevision, published_version as publishedVersion,
    created_by as createdBy, created_at as createdAt, updated_at as updatedAt
    FROM gadgets ${where}`
}

export async function requireGadget(env: ZugoidEnv, id: string, authorization: AuthorizationContext): Promise<GadgetRow> {
  const row = await env.DB.prepare(selectGadgetSql('WHERE id = ?')).bind(id).first<GadgetRow>()
  if (!row || spaceResourceDenied(authorization, 'gadgets', id)) fail(404, 'not_found', 'App not found')
  return row
}

export async function listGadgets(env: ZugoidEnv, actor: GadgetActor): Promise<GadgetListDTO> {
  const canManage = canManageGadgets(actor)
  if (!canManage && !canUseGadgets(actor)) fail(403, 'forbidden', 'Missing permission')
  if (canManage) {
    const result = await env.DB.prepare(`${selectGadgetSql(`WHERE space_id IN (${spaceSql(actor.authorization)})`)} ORDER BY position, created_at`).all<GadgetRow>()
    return { gadgets: (result.results ?? []).map(summary), canManage }
  }
  const result = await env.DB.prepare(
    `SELECT gadgets.id, versions.name, versions.description, gadgets.position,
      gadgets.draft_revision as draftRevision, gadgets.published_version as publishedVersion,
      gadgets.created_by as createdBy, gadgets.created_at as createdAt, versions.created_at as updatedAt
     FROM gadgets
     JOIN gadget_versions versions
       ON versions.gadget_id = gadgets.id AND versions.version = gadgets.published_version
     JOIN grants access ON access.gadget_version_id = versions.id
     WHERE access.role_id = ? AND gadgets.space_id IN (${spaceSql(actor.authorization)})
     ORDER BY gadgets.position, gadgets.created_at`,
  ).bind(actor.roleId).all<GadgetSummaryDTO>()
  return { gadgets: result.results ?? [], canManage }
}

export async function getGadgetDetail(env: ZugoidEnv, actor: GadgetActor, id: string): Promise<GadgetDetailDTO> {
  if (!canManageGadgets(actor)) fail(403, 'forbidden', 'Missing permission')
  const row = await requireGadget(env, id, actor.authorization)
  const access = await env.DB.prepare('SELECT role_id as roleId FROM grants WHERE gadget_id = ? ORDER BY role_id').bind(id).all<{ roleId: string }>()
  let draftSpec: GadgetSpec
  try { draftSpec = parseGadgetSpec(JSON.parse(row.draftSpecJson)) }
  catch { fail(409, 'gadget_draft_invalid', 'The App draft is invalid') }
  // Keep the installer reachable to repair deleted or edited Views.
  if (draftSpec.release) {
    for (const binding of draftSpec.bindings) authorizeResource(actor.authorization, 'databases', binding.source.databaseId)
  } else await validateGadgetSpec(env, draftSpec, { authorization: actor.authorization, spaceId: row.spaceId })
  return { ...summary(row), draftSpec, roleIds: (access.results ?? []).map(item => item.roleId) }
}

async function validateRoleIds(env: ZugoidEnv, roleIds: string[]): Promise<string[]> {
  const ids = [...new Set(roleIds)]
  if (!ids.length) return ids
  const placeholders = ids.map(() => '?').join(', ')
  const found = await env.DB.prepare(`SELECT id FROM roles WHERE id IN (${placeholders})`).bind(...ids).all<{ id: string }>()
  if ((found.results ?? []).length !== ids.length) fail(400, 'bad_request', 'A selected Role no longer exists')
  return ids
}

function roleStatements(env: ZugoidEnv, gadgetId: string, roleIds: string[], actorId: string) {
  const statements = [env.DB.prepare('DELETE FROM grants WHERE gadget_id = ?').bind(gadgetId)]
  const now = nowIso()
  for (const roleId of roleIds) {
    statements.push(env.DB.prepare('INSERT INTO grants (id, role_id, permissions, gadget_id, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(newId(), roleId, Permission.useGadgets, gadgetId, actorId, now))
  }
  return statements
}

export async function createGadget(
  env: ZugoidEnv,
  actor: GadgetActor,
  input: { name: string; description?: string; spec?: GadgetSpec; roleIds?: string[] },
): Promise<GadgetDetailDTO> {
  if (!canManageGadgets(actor)) fail(403, 'forbidden', 'Managing Apps also requires Manage data')
  const spaceId = creationSpaceId(actor.authorization)
  if (!spaceId) fail(403, 'forbidden', 'Choose a Space first')
  const spec = await validateGadgetSpec(env, input.spec ?? emptyGadgetSpec(), { authorization: actor.authorization, spaceId })
  if (spec.release) fail(400, 'invalid_package', 'Stage the package in an App draft')
  const roleIds = await validateRoleIds(env, input.roleIds ?? [])
  const duplicate = await env.DB.prepare('SELECT id FROM gadgets WHERE space_id = ? AND lower(name) = lower(?) LIMIT 1').bind(spaceId, input.name).first()
  if (duplicate) fail(409, 'duplicate_name', 'An App with this name already exists')
  const position = await env.DB.prepare('SELECT COALESCE(MAX(position), 0) + 1024 as value FROM gadgets WHERE space_id = ?').bind(spaceId).first<{ value: number }>()
  const id = newId()
  const now = nowIso()
  await env.DB.prepare(
    `INSERT INTO gadgets (id, space_id, name, description, draft_spec_json, draft_revision, position, created_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`,
  ).bind(id, spaceId, input.name, input.description ?? '', JSON.stringify(spec), position?.value ?? 1024, actor.user.id, now, now).run()
  await env.DB.batch(roleStatements(env, id, roleIds, actor.user.id))
  await writeAudit(env, { serverId: actor.serverId, actorId: actor.user.id, action: 'gadget.create', targetType: 'gadget', targetId: id, meta: { name: input.name }, authorization: actor.authorization })
  return { id, name: input.name, description: input.description ?? '', position: position?.value ?? 1024, draftRevision: 1, publishedVersion: null, createdBy: actor.user.id, createdAt: now, updatedAt: now, draftSpec: spec, roleIds }
}

export async function updateGadget(
  env: ZugoidEnv,
  actor: GadgetActor,
  id: string,
  input: { revision: number; name?: string; description?: string; spec?: GadgetSpec; roleIds?: string[] },
): Promise<GadgetDetailDTO> {
  if (!canManageGadgets(actor)) fail(403, 'forbidden', 'Managing Apps also requires Manage data')
  const current = await requireGadget(env, id, actor.authorization)
  if (current.draftRevision !== input.revision) fail(409, 'stale_gadget', 'This App changed elsewhere. Reload and try again.')
  if (input.name && await env.DB.prepare('SELECT id FROM gadgets WHERE id <> ? AND space_id = ? AND lower(name) = lower(?) LIMIT 1').bind(id, current.spaceId, input.name).first()) {
    fail(409, 'duplicate_name', 'An App with this name already exists')
  }
  const spec = await validateGadgetSpec(env, input.spec ?? JSON.parse(current.draftSpecJson), { authorization: actor.authorization, spaceId: current.spaceId })
  const previous = parseGadgetSpec(JSON.parse(current.draftSpecJson))
  if ((previous.release || spec.release) && JSON.stringify(previous) !== JSON.stringify(spec))
    fail(400, 'invalid_package', 'Use the package installer to change App resources')
  const roleIds = input.roleIds ? await validateRoleIds(env, input.roleIds) : null
  try {
    await env.DB.batch([
      env.DB.prepare(`UPDATE gadgets SET name=?,description=?,draft_spec_json=?,
        draft_revision=CASE WHEN draft_revision=? THEN draft_revision+1 ELSE 0 END,updated_at=? WHERE id=?`)
        .bind(input.name ?? current.name, input.description ?? current.description, JSON.stringify(spec), input.revision, nowIso(), id),
      ...(roleIds ? roleStatements(env, id, roleIds, actor.user.id) : []),
      // Removing an App role revokes live access immediately. Additions still require publish.
      ...(roleIds && previous.release ? [env.DB.prepare(`DELETE FROM grants WHERE gadget_version_id=(
        SELECT v.id FROM gadget_versions v JOIN gadgets g ON g.id=v.gadget_id AND g.published_version=v.version
        WHERE g.id=? AND json_extract(v.spec_json,'$.release') IS NOT NULL)
        AND role_id NOT IN (SELECT role_id FROM grants WHERE gadget_id=?)`).bind(id, id)] : []),
    ])
  } catch (error) {
    if ((await requireGadget(env, id, actor.authorization)).draftRevision !== input.revision)
      fail(409, 'stale_gadget', 'This App changed elsewhere. Reload and try again.')
    throw error
  }
  await writeAudit(env, { serverId: actor.serverId, actorId: actor.user.id, action: 'gadget.update', targetType: 'gadget', targetId: id, meta: { fields: Object.keys(input).filter(key => key !== 'revision') }, authorization: actor.authorization })
  return getGadgetDetail(env, actor, id)
}

export async function publishGadget(env: ZugoidEnv, actor: GadgetActor, id: string, revision: number,
  build?: { id: string; spec: GadgetSpec; name?: string; description?: string; web?: GadgetWebBuild }, unotToken?: string): Promise<GadgetDetailDTO> {
  if (!canManageGadgets(actor)) fail(403, 'forbidden', 'Managing Apps also requires Manage data')
  const current = await requireGadget(env, id, actor.authorization)
  if (current.draftRevision !== revision) fail(409, 'stale_gadget', 'This App changed elsewhere. Reload and try again.')
  const name = build?.name ?? current.name
  const description = build?.description ?? current.description
  if (build?.name && await env.DB.prepare('SELECT id FROM gadgets WHERE id <> ? AND space_id = ? AND lower(name) = lower(?) LIMIT 1').bind(id, current.spaceId, name).first()) {
    fail(409, 'duplicate_name', 'An App with this name already exists')
  }
  const spec = await validateGadgetSpec(env, build?.spec ?? JSON.parse(current.draftSpecJson), { publish: true, authorization: actor.authorization, spaceId: current.spaceId })
  if (build && (spec.release || JSON.parse(current.draftSpecJson).release)) fail(409, 'incompatible_build', 'Use the package installer for this App')
  if (spec.release) {
    const pkg = await readAppPackage(env, id, spec)
    if (pkg.unot) {
      if (!unotToken) fail(409, 'missing_invite', 'Publish this build to Unot from Apps')
      const game = pkg.unot
      const base = spec.release.match
      const link = await unotSession(env.PUBLIC_ORIGIN, unotToken, call => sendMatch(call, game, base, id))
      Object.assign(spec.release, link)
    }
  }
  const version = (current.publishedVersion ?? 0) + 1
  const versionId = newId()
  const now = nowIso()
  const migrations = appMigrations(env, spec, versionId, actor.user.id, now)
  const results = await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO gadget_versions (id, gadget_id, version, name, description, spec_json, created_by, created_at)
       SELECT ?, id, ?, ?, ?, ?, ?, ? FROM gadgets WHERE id = ? AND draft_revision = ? AND published_version IS ?`,
    ).bind(versionId, version, name, description, JSON.stringify(build?.web ? { ...spec, web: build.web } : spec), actor.user.id, now, id, revision, current.publishedVersion),
    env.DB.prepare(
      `INSERT INTO grants (id, role_id, permissions, gadget_version_id, created_by, created_at)
       SELECT lower(hex(randomblob(16))), access.role_id, access.permissions, versions.id, ?, ?
       FROM gadget_versions versions
       JOIN grants access ON access.gadget_id = versions.gadget_id
       WHERE versions.id = ? AND versions.gadget_id = ?`,
    ).bind(actor.user.id, now, versionId, id),
    env.DB.prepare(`UPDATE gadgets SET published_version=?, updated_at=?, name=?, description=?, draft_spec_json=?, draft_revision=draft_revision+?
      WHERE id=? AND EXISTS (SELECT 1 FROM gadget_versions WHERE id=?)`)
      .bind(version, now, name, description, JSON.stringify(spec), build || migrations.statements.length || unotToken ? 1 : 0, id, versionId),
    ...migrations.statements,
    ...(build ? [env.DB.prepare(`UPDATE project_builds SET published_version=? WHERE id=?
      AND EXISTS (SELECT 1 FROM gadget_versions WHERE id=?)`).bind(version, build.id, versionId)] : []),
  ])
  if (!results[0]?.meta.changes) fail(409, 'stale_gadget', 'This App changed elsewhere. Reload and try again.')
  migrations.notify()
  await writeAudit(env, { serverId: actor.serverId, actorId: actor.user.id, action: 'gadget.publish', targetType: 'gadget', targetId: id, meta: { version, digest: spec.release?.digest }, authorization: actor.authorization })
  return getGadgetDetail(env, actor, id)
}
