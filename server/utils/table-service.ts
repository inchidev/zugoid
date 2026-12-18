import { fieldColumn } from '../../shared/data-store'
import { storeIdSql } from './data-store'
import { dataNameWrite } from './data-conflicts'
import { z } from 'zod'
import { DatabaseFieldTypes, hasFieldOptions, normalizeDatabaseOptions } from '../../shared/database'
import { authorize, authorizeResource, ServerAction, type AuthorizationContext } from '../../shared/authorization'
import { newId, nowIso } from '../../shared/ids'
import { creationSpaceId } from '../../shared/spaces'
import type { DatabaseDTO, DatabaseFieldDTO } from '../../shared/types'
import type { ZugoidEnv } from '../../workers/env'
import { auditStatement } from './messages'
import { signalDataChanged } from '../../workers/data-events'
import { fail } from './cf'
import { databaseFieldConfig, requireDatabaseInSpace } from './database-data'

export const createTableSchema = z.object({
  storeId: z.string().min(1).optional().describe('Use storeId from list_tables to add a sibling table. Omit for a new database.'),
  name: z.string().trim().min(1).max(80),
  fields: z.array(z.object({
    name: z.string().trim().min(1).max(80),
    type: z.enum(DatabaseFieldTypes),
    options: z.array(z.string().max(80)).max(50).default([]),
    /** For a relation: the database it links to, or "self" for this new table. */
    relation: z.object({ databaseId: z.string().min(1) }).optional(),
  }).refine(field => field.type !== 'relation' || field.relation, 'A relation field needs a target database')).max(30).default([]),
})

/** Create a complete research table atomically; partial schemas are never published. */
export async function createTable(env: ZugoidEnv, authorization: AuthorizationContext, input: z.input<typeof createTableSchema>): Promise<DatabaseDTO> {
  const plan = await planTable(env, authorization, input)
  await dataNameWrite(() => env.DB.batch(plan.statements))
  void signalDataChanged(env, 'database', plan.database.id, plan.database.id)
  return plan.database
}

/** App installs commit all new tables and the draft pointer in one catalog transaction. */
export async function planTable(env: ZugoidEnv, authorization: AuthorizationContext, input: z.input<typeof createTableSchema>, sibling?: string) {
  authorize(authorization, ServerAction.manageData)
  const spaceId = creationSpaceId(authorization)
  if (!spaceId) fail(403, 'forbidden', 'Choose a Space first')
  authorizeResource(authorization, 'databases', '*')
  const body = createTableSchema.parse(input)
  const names = body.fields.map(field => field.name.toLowerCase())
  if (new Set(names).size !== names.length) fail(400, 'duplicate_field', 'Field names must be unique')
  if (await env.DB.prepare('SELECT id FROM database_definitions WHERE space_id=? AND lower(name)=lower(?)').bind(spaceId, body.name).first()) fail(409, 'duplicate_name', 'A table with this name exists')
  const position = await env.DB.prepare('SELECT COALESCE(MAX(position),0) as position FROM database_definitions WHERE archived_at IS NULL AND space_id=?').bind(spaceId).first<{ position: number }>()
  const id = newId()
  const now = nowIso()
  const storeId = body.storeId ?? sibling ?? id
  if (body.storeId) {
    const parent = await env.DB.prepare(`SELECT id FROM database_definitions WHERE ${storeIdSql}=? AND space_id=? AND deleted_at IS NULL AND archived_at IS NULL LIMIT 1`)
      .bind(storeId, spaceId).first<{ id: string }>()
    if (!parent) fail(404, 'not_found', 'Database not found')
    authorizeResource(authorization, 'databases', parent.id)
    if (await env.DB.prepare("SELECT 1 FROM data_stores WHERE id=? AND storage_key LIKE 'restore:%'").bind(storeId).first())
      fail(409, 'restore_pending', 'Restore the database before adding a table.')
  }
  const fields: Array<DatabaseFieldDTO & { slot: string }> = []
  for (const [index, field] of body.fields.entries()) {
    const fieldId = newId()
    const slot = fieldColumn(fieldId)
    const relation = field.type === 'relation' && field.relation
      ? { databaseId: field.relation.databaseId === 'self' ? id : await requireDatabaseInSpace(env, field.relation.databaseId, spaceId) }
      : null
    fields.push({ id: fieldId, databaseId: id, name: field.name, type: field.type, slot, relation,
      options: hasFieldOptions(field.type) ? normalizeDatabaseOptions(field.options) : [], position: (index + 1) * 1024, createdAt: now, updatedAt: now })
  }
  const audit = await auditStatement(env, { serverId: authorization.serverId, actorId: authorization.principal.id, action: 'database.create',
    targetType: 'database', targetId: id, meta: { name: body.name, fieldCount: fields.length }, authorization })
  const statements = [
    env.DB.prepare('INSERT INTO database_definitions(id,space_id,name,position,created_by,created_at,updated_at) VALUES(?,?,?,?,?,?,?)')
      .bind(id, spaceId, body.name, (position?.position ?? 0) + 1024, authorization.principal.id, now, now),
    env.DB.prepare('INSERT OR IGNORE INTO data_stores(id,storage_key) VALUES(?,?)').bind(storeId, newId()),
    env.DB.prepare('INSERT INTO data_store_tables(table_id,store_id) VALUES(?,?)').bind(id, storeId),
    ...fields.map(field => env.DB.prepare('INSERT INTO database_fields(id,database_id,name,type,slot,config_json,position,created_by,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)')
      .bind(field.id, id, field.name, field.type, field.slot, databaseFieldConfig(field), field.position, authorization.principal.id, now, now)),
    audit,
  ]
  const database: DatabaseDTO = { id, storeId, name: body.name, position: (position?.position ?? 0) + 1024, createdBy: authorization.principal.id, archivedAt: null,
    createdAt: now, updatedAt: now, fields: fields.map(({ slot: _slot, ...field }) => field), items: [] }
  return { statements, database }
}
