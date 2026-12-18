import { openTable, detachedTable, propertyPatch } from './data-store'
import type { AuthorizationContext } from '../../shared/authorization'
import type { GadgetBinding, GadgetRuntimeDTO, GadgetSpec } from '../../shared/gadgets'
import { z } from 'zod'
import { newId, nowIso } from '../../shared/ids'
import type { DatabaseValue } from '../../shared/database'
import type { DatabaseItemDTO } from '../../shared/types'
import type { ZugoidEnv } from '../../workers/env'
import { canManageGadgets, canUseGadgets, getGadgetDetail, requireGadget, type GadgetActor, type GadgetRow } from './gadget-catalog'
import { fail } from './cf'
import { databaseFieldsFor, databaseSqlValue, storedItemDto, loadDatabaseItem, requireDatabase, requireDatabaseItem } from './database-data'
import { databaseItemMatchesView, loadDatabasePage } from './database-views'
import { validateGadgetSpec } from './gadget-spec'
import type { Membership } from './guards'
import { writeAudit } from './messages'

async function requireRuntimeAccess(env: ZugoidEnv, actor: GadgetActor, gadgetId: string, packageOnly = false): Promise<{ gadget: GadgetRow, authorization?: AuthorizationContext }> {
  if (!canUseGadgets(actor)) fail(403, 'forbidden', 'Missing permission')
  const gadget = await requireGadget(env, gadgetId, actor.authorization)
  if (!gadget.publishedVersion) fail(404, 'not_found', 'App not found')
  const access = await env.DB.prepare(
    `SELECT 1 FROM gadget_versions versions
     JOIN grants access ON access.gadget_version_id = versions.id
     WHERE versions.gadget_id = ? AND versions.version = ? AND access.role_id = ?`,
  ).bind(gadgetId, gadget.publishedVersion, actor.roleId).first()
  if (!access && !canManageGadgets(actor) && !(packageOnly && actor.authorization.principal.isOwner && !actor.authorization.delegation)) fail(404, 'not_found', 'App not found')
  return { gadget, authorization: access ? undefined : actor.authorization }
}

const webBuildSchema = z.object({ projectId: z.string().uuid(), buildId: z.string().uuid(), digest: z.string().regex(/^[a-f0-9]{64}$/) })
type PublishedGadget = { name: string, description: string, spec: GadgetSpec, web?: z.infer<typeof webBuildSchema> }

async function loadPublishedGadget(env: ZugoidEnv, gadget: GadgetRow, authorization?: AuthorizationContext): Promise<PublishedGadget> {
  const row = await env.DB.prepare(
    'SELECT name, description, spec_json as specJson FROM gadget_versions WHERE gadget_id = ? AND version = ?',
  ).bind(gadget.id, gadget.publishedVersion).first<{ name: string, description: string, specJson: string }>()
  if (!row) fail(409, 'gadget_version_missing', 'The published App Version is missing')
  let value: unknown
  let web: PublishedGadget['web']
  try {
    value = JSON.parse(row.specJson)
    web = z.object({ web: webBuildSchema.optional() }).parse(value).web
  }
  catch { fail(409, 'gadget_version_invalid', 'The published App Version is invalid') }
  return { name: row.name, description: row.description, web, spec: await validateGadgetSpec(env, value, { publish: true, authorization, spaceId: gadget.spaceId }) }
}

function projectItem(item: DatabaseItemDTO, binding: GadgetBinding): DatabaseItemDTO {
  const fields = new Set(binding.fieldIds)
  return { ...item, values: Object.fromEntries(Object.entries(item.values).filter(([fieldId]) => fields.has(fieldId))) }
}

/** Open is the only read interface the UI needs; all source resolution stays behind this seam. */
export async function openGadget(env: ZugoidEnv, actor: Membership, gadgetId: string): Promise<GadgetRuntimeDTO> {
  const { gadget, authorization } = await requireRuntimeAccess(env, actor, gadgetId)
  const published = await loadPublishedGadget(env, gadget, authorization)
  const info = { id: gadget.id, name: published.name, description: published.description, version: gadget.publishedVersion! }
  if (published.web || published.spec.release) return { gadget: info, spec: published.spec, datasets: [], web: true }
  return renderGadget(env, info, published.spec, authorization)
}

export async function requirePublishedWebApp(env: ZugoidEnv, actor: Membership, gadgetId: string, version: number) {
  const { gadget, authorization } = await requireRuntimeAccess(env, actor, gadgetId)
  if (version !== gadget.publishedVersion) fail(409, 'app_version_changed', 'The App was updated. Reopen it to use the new version.')
  const { spec, web } = await loadPublishedGadget(env, gadget, authorization)
  if (!web) fail(404, 'not_found', 'Web App not found')
  return { ...web, spec, authorization }
}

/** Use the editor's own Data access for Preview. Only published Apps can invoke actions. */
export async function previewGadget(env: ZugoidEnv, actor: Membership, gadgetId: string): Promise<GadgetRuntimeDTO> {
  const draft = await getGadgetDetail(env, actor, gadgetId)
  if (draft.draftSpec.release) return {
    gadget: { id: draft.id, name: draft.name, description: draft.description, version: draft.draftRevision },
    spec: draft.draftSpec, datasets: [], web: true,
  }
  return renderGadget(env, { id: draft.id, name: draft.name, description: draft.description, version: draft.draftRevision }, draft.draftSpec, actor.authorization)
}

export async function previewGadgetBuild(env: ZugoidEnv, actor: Membership, gadgetId: string, input: { spec: GadgetSpec; name?: string; description?: string; web?: boolean; revision?: number }): Promise<GadgetRuntimeDTO> {
  if (!canManageGadgets(actor)) fail(403, 'forbidden', 'Missing permission')
  const app = await requireGadget(env, gadgetId, actor.authorization)
  if (input.revision !== undefined && input.revision !== app.draftRevision) fail(409, 'stale_gadget', 'The App draft changed. Try staging again.')
  const spec = await validateGadgetSpec(env, input.spec, { publish: true, authorization: actor.authorization, spaceId: app.spaceId })
  const gadget = { id: app.id, name: input.name ?? app.name, description: input.description ?? app.description, version: app.draftRevision }
  if (input.web) return { gadget, spec, datasets: [], web: true }
  return renderGadget(env, gadget, spec, actor.authorization)
}

async function renderGadget(env: ZugoidEnv, gadget: GadgetRuntimeDTO['gadget'], spec: GadgetSpec, authorization?: AuthorizationContext): Promise<GadgetRuntimeDTO> {
  const datasets = await Promise.all(spec.bindings.map(async (binding) => {
    const page = await loadDatabasePage(env, binding.source.databaseId, {
      viewId: binding.source.viewId,
      page: 1,
      pageSize: 50,
      authorization,
    })
    const visible = new Set(binding.fieldIds)
    return {
      binding,
      database: { id: page.database.id, name: page.database.name },
      view: { id: page.view.id, name: page.view.name },
      fields: page.database.fields.filter(field => visible.has(field.id)),
      items: page.items.map(item => projectItem(item, binding)),
      total: page.total,
    }
  }))
  return { gadget, spec, datasets }
}

export type GadgetInvocation = {
  bindingId: string
  operation: 'create' | 'update'
  recordId?: string
  title?: string
  values?: Record<string, DatabaseValue>
  version?: number
}

async function createRecord(
  env: ZugoidEnv,
  actor: Membership,
  gadgetId: string,
  binding: GadgetBinding,
  input: GadgetInvocation,
): Promise<DatabaseItemDTO> {
  await requireDatabase(env, binding.source.databaseId, true)
  const fields = await databaseFieldsFor(env, binding.source.databaseId)
  const allowed = new Set(binding.fieldIds)
  const fieldMap = new Map(fields.filter(field => allowed.has(field.id)).map(field => [field.id, field]))
  const title = input.title?.trim() || 'Untitled'
  const patch = []
  for (const [fieldId, value] of Object.entries(input.values ?? {})) {
    const field = fieldMap.get(fieldId)
    if (!field) fail(400, 'gadget_field_denied', 'The App cannot write one of the supplied Fields')
    if (field.type === 'relation') fail(400, 'gadget_field_denied', 'Apps cannot write relation Fields yet')
    patch.push({ id: fieldId, value: databaseSqlValue(field, value) })
  }
  const db = await openTable(env, binding.source.databaseId, fields)
  const result = await db.append(binding.source.databaseId, { actor: actor.user.id, now: nowIso(),
    rows: [{ title, values: Object.fromEntries(patch.map(c => [c.id, c.value])), relations: {} }] })
  if ('conflict' in result) fail(409, 'request_conflict', 'Record already exists')
  const id = result.ids[0]!
  await writeAudit(env, {
    serverId: actor.serverId,
    actorId: actor.user.id,
    action: 'gadget.record.create',
    targetType: 'database_item',
    targetId: id,
    meta: { gadgetId, bindingId: binding.id, databaseId: binding.source.databaseId },
    authorization: actor.authorization,
  })
  return projectItem((await loadDatabaseItem(env, id))!, binding)
}

async function updateRecord(
  env: ZugoidEnv,
  actor: Membership,
  gadgetId: string,
  binding: GadgetBinding,
  input: GadgetInvocation,
): Promise<DatabaseItemDTO> {
  if (!input.recordId || !input.version) fail(400, 'bad_request', 'Updating a Record requires its id and version')
  const current = await requireDatabaseItem(env, input.recordId)
  if (current.databaseId !== binding.source.databaseId) fail(400, 'gadget_source_denied', 'The Record does not belong to this App Binding')
  if (!await databaseItemMatchesView(env, current.databaseId, binding.source.viewId, input.recordId)) {
    fail(400, 'gadget_source_denied', 'The Record does not belong to this App Binding')
  }
  await requireDatabase(env, current.databaseId, true)
  if (current.version !== input.version) fail(409, 'stale_record', 'This Record changed elsewhere. Reload and try again.')
  const fields = await databaseFieldsFor(env, current.databaseId)
  const allowed = new Set(binding.fieldIds)
  const fieldMap = new Map(fields.filter(field => allowed.has(field.id)).map(field => [field.id, field]))
  const assignments = ['updated_at = ?', 'version = version + 1']
  const values: Array<string | number | null> = [nowIso()]
  if (input.title !== undefined) {
    const title = input.title.trim()
    if (!title) fail(400, 'bad_request', 'Record title is required')
    assignments.push('title = ?')
    values.push(title)
  }
  const patch = []
  for (const [fieldId, value] of Object.entries(input.values ?? {})) {
    const field = fieldMap.get(fieldId)
    if (!field) fail(400, 'gadget_field_denied', 'The App cannot write one of the supplied Fields')
    if (field.type === 'relation') fail(400, 'gadget_field_denied', 'Apps cannot write relation Fields yet')
    patch.push({ id: fieldId, value: databaseSqlValue(field, value) })
  }
  if (!patch.length && assignments.length === 2) fail(400, 'bad_request', 'No Record changes were supplied')
  let saved: DatabaseItemDTO
  if (await detachedTable(env, input.recordId) === current.databaseId) {
    const db = await openTable(env, current.databaseId, fields)
    const row = await db.edit(current.databaseId, { id: input.recordId, version: input.version, title: input.title?.trim(),
      actor: actor.user.id, now: nowIso(), values: Object.fromEntries(patch.map(c => [c.id, c.value])), relations: {} })
    if (!row) fail(409, 'stale_record', 'This Record changed elsewhere. Reload and try again.')
    saved = storedItemDto(row, fields)
  } else {
    const mutation = newId()
    assignments.push('mutation_id = ?')
    const [updated] = await env.DB.batch([
      env.DB.prepare(
        `UPDATE data_items SET ${assignments.join(', ')} WHERE id = ? AND version = ?
         RETURNING id`,
      ).bind(...values, mutation, input.recordId, input.version),
      ...propertyPatch(env, current.databaseId, input.recordId, patch, mutation),
    ])
    if (!updated?.results.length) fail(409, 'stale_record', 'This Record changed elsewhere. Reload and try again.')
    saved = (await loadDatabaseItem(env, input.recordId))!
  }
  await writeAudit(env, {
    serverId: actor.serverId,
    actorId: actor.user.id,
    action: 'gadget.record.update',
    targetType: 'database_item',
    targetId: input.recordId,
    meta: { gadgetId, bindingId: binding.id, databaseId: binding.source.databaseId, fields: [...Object.keys(input.values ?? {}), ...(input.title !== undefined ? ['title'] : [])] },
    authorization: actor.authorization,
  })
  return projectItem(saved, binding)
}

/** Invoke enforces published capabilities before dispatching a domain mutation. */
export async function invokeGadget(env: ZugoidEnv, actor: Membership, gadgetId: string, input: GadgetInvocation): Promise<DatabaseItemDTO> {
  const { gadget, authorization } = await requireRuntimeAccess(env, actor, gadgetId)
  const { spec } = await loadPublishedGadget(env, gadget, authorization)
  if (spec.release) fail(403, 'app_version_required', 'Use the versioned App operation')
  const binding = spec.bindings.find(candidate => candidate.id === input.bindingId)
  if (!binding || !binding.operations.includes(input.operation)) fail(403, 'gadget_operation_denied', 'This App does not allow that operation')
  if (input.operation === 'create') return createRecord(env, actor, gadgetId, binding, input)
  return updateRecord(env, actor, gadgetId, binding, input)
}

export async function activeAppSpec(env: ZugoidEnv, actor: GadgetActor, id: string, version: number) {
  const { gadget } = await requireRuntimeAccess(env, actor, id, true)
  if (gadget.publishedVersion !== version) fail(409, 'app_version_changed', 'Reopen the updated App')
  const { spec } = await loadPublishedGadget(env, gadget, actor.authorization)
  if (!spec.release) fail(404, 'not_found', 'No active App package')
  return spec
}
