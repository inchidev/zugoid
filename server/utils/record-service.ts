import { detachedTable, openTable, propertyPatch, storedValues } from './data-store'
import { fieldColumn, rowTable } from '../../shared/data-store'
import { liveItemSql, requireItem } from './item-access'
import { sha256Hex } from '../../shared/server-settings'
import { z } from 'zod'
import { newId, nowIso } from '../../shared/ids'
import { authorize, authorizeResource, ServerAction, type AuthorizationContext } from '../../shared/authorization'
import type { ZugoidEnv } from '../../workers/env'
import { fail } from './cf'
import { type StoredDatabaseField, type PreparedRecordValues, databaseFieldsFor, databaseItemDto, storedItemDto, linkStatements, loadDatabaseItem, prepareRecordValues, requireDatabase, requireDatabaseItem } from './database-data'
import { loadDatabasePage } from './database-views'
import { writeAudit } from './messages'
import { signalDataChanged } from '../../workers/data-events'

const valueSchema = z.union([z.string(), z.number().finite(), z.boolean(), z.array(z.string().max(200)).max(100), z.null()])
export const createRecordSchema = z.object({ requestId: z.string().min(1).max(120).optional(), title: z.string().trim().min(1).max(500).default('Untitled'), values: z.record(z.string(), valueSchema).default({}) })
export const readRecordsSchema = z.object({ databaseId: z.string().min(1), page: z.number().int().positive().default(1), pageSize: z.number().int().min(1).max(100).default(50), search: z.string().max(200).default(''), viewId: z.string().min(1).optional() })
export const updateRecordSchema = z.object({
  title: z.string().trim().min(1).max(500).optional(),
  position: z.number().int().min(0).optional(),
  values: z.record(z.string(), valueSchema).optional(),
  version: z.number().int().positive(),
}).refine(body => body.title !== undefined || body.values !== undefined || body.position !== undefined, 'No changes')

/** Metadata is checked inside the write transaction, so a removed or reconfigured field cannot capture stale values. */
function recordWriteGuard(databaseId: string, fields: StoredDatabaseField[], supplied: Record<string, unknown>) {
  const expected = fields.filter(field => Object.hasOwn(supplied, field.id)).map(field => ({ id: field.id, slot: field.slot, type: field.type, options: JSON.stringify(field.options), relation: field.relation?.databaseId ?? null }))
  return {
    sql: `EXISTS (SELECT 1 FROM database_definitions WHERE id=? AND deleted_at IS NULL AND archived_at IS NULL)
      AND (SELECT COUNT(*) FROM database_fields f JOIN json_each(?) e ON f.id=json_extract(e.value,'$.id')
        WHERE f.database_id=? AND f.deleted_at IS NULL AND f.slot=json_extract(e.value,'$.slot') AND f.type=json_extract(e.value,'$.type')
        AND COALESCE(json_extract(f.config_json,'$.options'),'[]')=json_extract(e.value,'$.options')
        AND json_extract(f.config_json,'$.relation.databaseId') IS json_extract(e.value,'$.relation'))=?`,
    values: [databaseId, JSON.stringify(expected), databaseId, expected.length],
  }
}

export async function readRecords(env: ZugoidEnv, authorization: AuthorizationContext, databaseId: string, page = 1, options: { pageSize?: number, search?: string, viewId?: string } = {}) {
  authorize(authorization, ServerAction.readRecords)
  // Decided without the boundary: the database lookup makes another Space's answer as missing.
  authorizeResource(authorization, 'databases', databaseId)
  const input = readRecordsSchema.parse({ databaseId, page, ...options })
  const data = await loadDatabasePage(env, databaseId, { ...input, viewId: input.viewId ?? null, authorization })
  return { ...data, view: input.viewId ? data.view : null, nextPage: input.page * input.pageSize < data.total ? input.page + 1 : null }
}

export async function createRecord(env: ZugoidEnv, authorization: AuthorizationContext, databaseId: string, input: z.input<typeof createRecordSchema>) {
  authorize(authorization, ServerAction.writeRecords)
  authorizeResource(authorization, 'databases', databaseId)
  const body = createRecordSchema.parse(input)
  await requireDatabase(env, databaseId, true, authorization)
  const fields = await databaseFieldsFor(env, databaseId)
  const prepared = await prepareRecordValues(env, new Map(fields.map(f => [f.id, f])), body.values,
    () => fail(400, 'bad_request', 'Unknown field'), target => authorizeResource(authorization, 'databases', target), authorization)
  const digest = body.requestId ? await recordDigest(body) : undefined
  const db = await openTable(env, databaseId, fields)
  const receipt = await db.append(databaseId, {
    actor: authorization.principal.id, now: nowIso(), key: body.requestId ? 'row:' + body.requestId : undefined, digest,
    rows: [{ title: body.title, ...rowValues(prepared) }],
  })
  if ('conflict' in receipt) fail(409, 'request_conflict', 'This request ID was already used for different values')
  const id = receipt.ids[0]!
  if (receipt.replay && !await detachedTable(env, id)) {
    const current = await requireItem(env, authorization, id)
    if (current.databaseId !== databaseId) fail(409, 'record_moved', 'Record moved to another table')
  }
  const item = await loadDatabaseItem(env, id)
  if (!item) fail(409, 'record_removed', 'The record created by this request was removed')
  if (!receipt.replay) void signalDataChanged(env, 'item', id, databaseId)
  return item
}

export function recordDigest(body: z.output<typeof createRecordSchema>) {
  return sha256Hex(JSON.stringify([body.title, Object.entries(body.values).sort()]))
}

export function rowValues(prepared: PreparedRecordValues) {
  return {
    values: Object.fromEntries(prepared.columns.map(c => [c.id, c.value])),
    relations: Object.fromEntries(prepared.links.map(link => [link.field.id, link.targetIds])),
  }
}

export async function updateRecord(env: ZugoidEnv, authorization: AuthorizationContext, id: string, input: z.input<typeof updateRecordSchema>) {
  authorize(authorization, ServerAction.writeRecords)
  const body = updateRecordSchema.parse(input)
  const table = await detachedTable(env, id)
  if (table) {
    authorizeResource(authorization, 'databases', table)
    await requireDatabase(env, table, true, authorization)
    const fields = await databaseFieldsFor(env, table)
    const prepared = await prepareRecordValues(env, new Map(fields.map(f => [f.id, f])), body.values ?? {},
      () => fail(400, 'bad_request', 'Unknown field'), target => authorizeResource(authorization, 'databases', target), authorization)
    const db = await openTable(env, table, fields)
    const row = await db.edit(table, { id, version: body.version, title: body.title, position: body.position,
      actor: authorization.principal.id, now: nowIso(), ...rowValues(prepared) })
    if (!row) fail(409, 'stale_record', 'Record changed or removed. Reload before editing.')
    void signalDataChanged(env, 'item', id, table)
    return storedItemDto(row, fields)
  }
  await requireItem(env, authorization, id, true)
  const item = await requireDatabaseItem(env, id, authorization)
  authorizeResource(authorization, 'databases', item.databaseId)
  await requireDatabase(env, item.databaseId, true)
  if (item.version !== body.version) fail(409, 'stale_record', 'This record changed elsewhere. Reload and try again.')
  const fields = await databaseFieldsFor(env, item.databaseId)
  const fieldMap = new Map(fields.map(field => [field.id, field]))
  const now = nowIso()
  const mutationId = newId()
  const assignments = ['updated_at = ?', 'version = version + 1', 'mutation_id = ?']
  const values: Array<string | number | null> = [now, mutationId]
  if (body.title !== undefined) { assignments.push('title = ?'); values.push(body.title) }
  if (body.position !== undefined) { assignments.push('position = ?'); values.push(body.position) }
  const prepared = await prepareRecordValues(env, fieldMap, body.values ?? {}, () => fail(400, 'bad_request', 'A supplied field does not belong to this database'), targetId => authorizeResource(authorization, 'databases', targetId), authorization)
  const previous = await storedValues(env, item.databaseId, id)
  const relations = new Map<string, string[]>(Object.entries(JSON.parse(String(previous?.relations ?? '{}'))))
  const patch: Record<string, string[]> = {}
  const linksForPages = prepared.links.map(link => {
    if (!relations.has(link.field.id) && !link.targetIds.some(rowTable)) return link
    relations.set(link.field.id, link.targetIds)
    patch[link.field.id] = link.targetIds
    return { ...link, targetIds: [] }
  })
  const guard = recordWriteGuard(item.databaseId, fields, body.values ?? {})
  const results = await env.DB.batch([
    env.DB.prepare(
    `UPDATE data_items SET ${assignments.join(', ')} WHERE ${liveItemSql()} AND id = ? AND version = ? AND ${guard.sql}
     RETURNING *, database_id as databaseId, created_by as createdBy,
     created_at as createdAt, updated_at as updatedAt`,
    ).bind(...values, id, body.version, ...guard.values),
    ...propertyPatch(env, item.databaseId, id, prepared.columns, mutationId, Object.keys(patch).length ? patch : undefined),
    ...linkStatements(env, id, linksForPages, now, mutationId),
    env.DB.prepare('SELECT field_id as fieldId, target_item_id as targetId FROM database_item_links WHERE item_id = ? ORDER BY position, created_at').bind(id),
  ])
  const updated = results[0]?.results?.[0] as Parameters<typeof databaseItemDto>[0] | undefined
  if (!updated) fail(409, 'stale_record', 'This record changed elsewhere. Reload and try again.')
  await writeAudit(env, { serverId: authorization.serverId, actorId: authorization.principal.id, action: 'database_item.update', targetType: 'database_item', targetId: id, meta: { databaseId: item.databaseId, fields: [...Object.keys(body.values ?? {}), ...(body.title !== undefined ? ['title'] : [])] }, authorization })
  // The response carries exactly what this update committed, whoever writes next.
  const links = new Map<string, string[]>()
  for (const row of results.at(-1)?.results ?? []) {
    const link = row as { fieldId: string; targetId: string }
    links.set(link.fieldId, [...links.get(link.fieldId) ?? [], link.targetId])
  }
  for (const [field, ids] of relations) links.set(field, ids)
  await openTable(env, item.databaseId)
  void signalDataChanged(env, 'item', id, item.databaseId)
  const properties = Object.fromEntries(prepared.columns.map(column => [fieldColumn(column.id), column.value]))
  return databaseItemDto({ ...previous, ...updated, ...properties }, fields, links)
}
