import { runIsolated } from './app-isolate'
import { z } from 'zod'
import { packageSchema, type AppRelease, type AppPackage } from '../../shared/app-package'
import type { GadgetBinding, GadgetSpec } from '../../shared/gadgets'
import { authorizeResource } from '../../shared/authorization'
import { creationSpaceId } from '../../shared/spaces'
import { newId, nowIso } from '../../shared/ids'
import { sha256Hex } from '../../shared/server-settings'
import type { ZugoidEnv } from '../../workers/env'
import { fail, requireFiles } from './cf'
import { fieldColumn } from '../../shared/data-store'
import { databaseFieldConfig, databaseFieldsFor, requireDatabaseInSpace } from './database-data'
import { loadDatabaseViews } from './database-views'
import { dataNameWrite } from './data-conflicts'
import { parseGadgetSpec, validateGadgetSpec } from './gadget-spec'
import { planTable } from './table-service'
import { auditStatement } from './messages'
import { canManageGadgets, getGadgetDetail, requireGadget, type GadgetActor } from './gadget-catalog'
import { signalDataChanged } from '../../workers/data-events'

const artifactKey = (app: string, digest: string) => 'apps/' + app + '/' + digest + '.json'
export async function readAppPackage(env: ZugoidEnv, app: string, spec: GadgetSpec, verifyBindings = true) {
  const ref = spec.release
  if (!ref) fail(404, 'no_package', 'This version has no package')
  const object = await requireFiles(env).get(artifactKey(app, ref.digest))
  if (!object) fail(409, 'missing_package', 'Restore the missing App package')
  const text = await object.text()
  if (await sha256Hex(text) !== ref.digest) fail(409, 'package_changed', 'App package failed verification')
  const pkg = packageSchema.parse(JSON.parse(text))
  if (pkg.id !== ref.id || pkg.version !== ref.version || !!pkg.unot !== ref.game || pkg.resources.length !== spec.bindings.length)
    fail(409, 'package_changed', 'Incompatible App package')
  if (!verifyBindings) return pkg
  for (const resource of pkg.resources) {
    const binding = spec.bindings.find(b => b.id === resource.key)
    if (!binding || binding.fieldIds.length !== resource.fields.length ||
      binding.operations.some(op => op !== 'read' && !resource.actions.includes(op)) ||
      (binding.trash && !resource.actions.includes('trash'))) fail(409, 'invalid_binding', 'Incompatible App permissions')
    const fields = await databaseFieldsFor(env, binding.source.databaseId)
    if (resource.fields.some((f, i) => !fields.some(actual => actual.id === binding.fieldIds[i] && actual.type === f.type) &&
      !ref.additions?.some(a => a.source === resource.key && a.id === binding.fieldIds[i] && a.name === f.name && a.type === f.type)))
      fail(409, 'schema_changed', 'App field types have changed')
  }
  return pkg
}

export const stageSchema = z.object({
  revision: z.number().int().positive(),
  package: packageSchema.optional(),
  fromVersion: z.number().int().positive().optional(),
  sources: z.record(z.string(), z.union([z.literal('new'), z.object({ databaseId: z.string(), viewId: z.string() }).strict()])).optional(),
}).strict().refine(input => Boolean(input.package) !== Boolean(input.fromVersion), 'Choose a package or a previous version')

export async function managedApp(env: ZugoidEnv, actor: GadgetActor, app: string) {
  if (!canManageGadgets(actor)) fail(403, 'forbidden', 'Managing Apps also requires Manage data')
  return requireGadget(env, app, actor.authorization)
}

export async function versionSpec(env: ZugoidEnv, app: string, version: number) {
  const row = await env.DB.prepare('SELECT spec_json FROM gadget_versions WHERE gadget_id=? AND version=?').bind(app, version).first<{ spec_json: string }>()
  if (!row) fail(404, 'not_found', 'Unknown App version')
  return parseGadgetSpec(JSON.parse(row.spec_json))
}

export async function stagePackage(env: ZugoidEnv, actor: GadgetActor, app: string, input: z.infer<typeof stageSchema>, imported?: AppRelease['match']) {
  const row = await managedApp(env, actor, app)
  const { revision, fromVersion } = input
  if (row.draftRevision !== revision) fail(409, 'stale_gadget', 'Reload the App before staging')
  const current = parseGadgetSpec(JSON.parse(row.draftSpecJson))
  const pkg: AppPackage = input.package ?? await readAppPackage(env, app, await versionSpec(env, app, fromVersion!))
  if (current.release && current.release.id !== pkg.id) fail(409, 'package_mismatch', 'Install another product as a separate App')
  for (const h of pkg.handlers ?? []) await runIsolated(h.code)
  const text = JSON.stringify(pkg)
  const digest = await sha256Hex(text)
  const spec: GadgetSpec = { schemaVersion: 1, release: { id: pkg.id, version: pkg.version, digest, game: !!pkg.unot, gameOnly: !pkg.html, match: imported ?? current.release?.match }, bindings: [], sections: [] }
  const release = spec.release!
  const plans: Awaited<ReturnType<typeof planTable>>[] = []
  for (const resource of pkg.resources) {
    const old = current.bindings.find(b => b.id === resource.key)
    const selected = input.sources?.[resource.key] ?? old?.source ?? 'new'
    // A rollback can only narrow existing capabilities. No historic grants, invites or IDs are restored.
    if (fromVersion && (!old || input.sources)) fail(409, 'incompatible_release', 'Review resources by importing this package first')
    let source: GadgetBinding['source'], fields, viewVersion
    if (selected === 'new') {
      if (creationSpaceId(actor.authorization) !== row.spaceId) fail(403, 'forbidden', 'Choose the App Space')
      const initialFields = resource.fields.map(({ name, type }) => {
        if (type === 'select') fail(409, 'incompatible_field', 'Choose an existing table View for ' + name)
        return { name, type }
      })
      const plan = await planTable(env, actor.authorization, {
        name: row.name.slice(0, 77 - resource.label.length) + ' · ' + resource.label, fields: initialFields,
      }, plans[0]?.database.id)
      plans.push(plan)
      fields = plan.database.fields
      source = { type: 'database_view', databaseId: plan.database.id, viewId: 'default:' + plan.database.id }
      viewVersion = 1
    } else {
      authorizeResource(actor.authorization, 'databases', selected.databaseId)
      await requireDatabaseInSpace(env, selected.databaseId, row.spaceId)
      fields = await databaseFieldsFor(env, selected.databaseId)
      const view = (await loadDatabaseViews(env, selected.databaseId, fields)).find(v => v.id === selected.viewId)
      if (!view || view.layout !== 'table' || (fromVersion && view.version !== old?.viewVersion)) fail(409, 'invalid_view', 'Review the table View first')
      source = { type: 'database_view', databaseId: selected.databaseId, viewId: selected.viewId }
      viewVersion = view.version
    }
    const managed = selected === 'new' || (old?.source.databaseId === source.databaseId && current.release?.managed?.includes(resource.key))
    if (managed) (release.managed ??= []).push(resource.key)
    const fieldIds = resource.fields.map(f => {
      const field = fields.find(candidate => candidate.name === f.name && candidate.type === f.type)
      if (!field && f.type !== 'select' && managed && !fromVersion && source.viewId === 'default:' + source.databaseId &&
        !fields.some(candidate => candidate.name.toLowerCase() === f.name.toLowerCase())) {
        const id = newId()
        const additions = release.additions ??= []
        additions.push({ source: resource.key, id, name: f.name, type: f.type })
        return id
      }
      if (!field || (fromVersion && !old?.fieldIds.includes(field.id))) fail(409, 'incompatible_field', resource.key + ' needs ' + f.name + ' (' + f.type + ')')
      return field.id
    })
    const actions = resource.actions.filter(op => !fromVersion || (op === 'trash' ? old?.trash : old?.operations.includes(op)))
    const binding: GadgetBinding = { id: resource.key, label: resource.label, source, fieldIds, viewVersion,
      operations: ['read', ...actions.filter(op => op !== 'trash')], trash: actions.includes('trash') }
    if (selected !== 'new') await validateGadgetSpec(env, { ...spec, bindings: [binding] }, { spaceId: row.spaceId, authorization: actor.authorization })
    spec.bindings.push(binding)
  }
  if (!fromVersion) await requireFiles(env).put(artifactKey(app, digest), text)
  const audit = await auditStatement(env, { serverId: actor.serverId, actorId: actor.user.id, action: 'app.stage', targetType: 'gadget', targetId: app,
    meta: { digest, fromVersion }, authorization: actor.authorization })
  // A failed revision check must abort every table insert in the same transaction.
  try {
    await dataNameWrite(() => env.DB.batch([
      env.DB.prepare(`UPDATE gadgets SET draft_spec_json=?, updated_at=?,
        draft_revision=CASE WHEN draft_revision=? THEN draft_revision+1 ELSE 0 END WHERE id=?`)
        .bind(JSON.stringify(spec), nowIso(), revision, app),
      ...plans.flatMap(plan => plan.statements), audit,
    ]))
  } catch (error) {
    if ((await requireGadget(env, app, actor.authorization)).draftRevision !== revision) fail(409, 'stale_gadget', 'Reload the App before staging')
    throw error
  }
  for (const { database } of plans) void signalDataChanged(env, 'database', database.id, database.id)
  return getGadgetDetail(env, actor, app)
}

// The Data store materializes nullable columns on open. The catalog and deployment
// become visible together. A rollback narrows permissions without dropping columns.
export function appMigrations(env: ZugoidEnv, spec: GadgetSpec, versionId: string, user: string, now: string) {
  const tables = new Set<string>()
  const statements = (spec.release?.additions ?? []).map(field => {
    const table = spec.bindings.find(b => b.id === field.source)!.source.databaseId
    tables.add(table)
    return env.DB.prepare(`INSERT INTO database_fields(id,database_id,name,type,slot,config_json,position,created_by,created_at,updated_at)
      SELECT ?,?,?,?,?,?,(SELECT COALESCE(MAX(position),0)+1024 FROM database_fields WHERE database_id=?),?,?,?
      WHERE EXISTS (SELECT 1 FROM gadget_versions WHERE id=?)`)
      .bind(field.id, table, field.name, field.type, fieldColumn(field.id), databaseFieldConfig({ type: field.type, options: [], relation: null }),
        table, user, now, now, versionId)
  })
  if (spec.release) delete spec.release.additions
  return { statements, notify() { for (const id of tables) void signalDataChanged(env, 'database', id, id) } }
}
