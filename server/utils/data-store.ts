import type { ZugoidEnv } from '../../workers/env'
import { isDatabaseSlot } from '../../shared/database'
import type { StoreChange, StoreField, StoreRow, StoreRpc, Scalar } from '../../shared/data-store'
import { asRpc, fail } from './cf'
import { hasDocumentContent } from './document-content'

export const storeIdSql = 'COALESCE((SELECT store_id FROM data_store_tables WHERE table_id=database_definitions.id),database_definitions.id)'

export async function storeForTable(env: ZugoidEnv, tableId: string) {
  if (!env.DATA_DO) fail(503, 'data_unavailable', 'Database storage is unavailable')
  const lookup = () => env.DB.prepare(`SELECT ${storeIdSql} AS id, (SELECT storage_key FROM data_stores WHERE id=${storeIdSql}) AS key
    FROM database_definitions WHERE id=?`).bind(tableId).first<{ id: string; key: string | null }>()
  let entry = await lookup()
  if (entry && !entry.key) {
    await env.DB.batch([
      env.DB.prepare('INSERT OR IGNORE INTO data_stores(id,storage_key) VALUES(?,?)').bind(entry.id, crypto.randomUUID()),
      env.DB.prepare(`INSERT OR IGNORE INTO data_store_tables(table_id,store_id,root_count)
        SELECT ?,?,COUNT(*) FROM data_items WHERE database_id=? AND parent_id IS NULL AND deleted_at IS NULL`)
        .bind(tableId, entry.id, tableId),
    ])
    entry = await lookup()
  }
  if (!entry?.key) fail(404, 'not_found', 'Table not found')
  const id = entry.id
  const key = entry.key.replace(/^restore:/, '')
  const db = asRpc<StoreRpc>(env.DATA_DO.getByName(key))
  if (entry.key !== key) {
    // Resume a logical restore without ever serving a partly imported database.
    for (let part = 0, i = 0; i < 24; i++) {
      const page = await env.DB.prepare('SELECT payload FROM data_restore_pages WHERE store_id=? AND part=?')
        .bind(id, part).first<{ payload: string }>()
      if (!page || page.payload === 'complete') {
        if (page) await env.DB.batch([
          env.DB.prepare('UPDATE data_stores SET storage_key=? WHERE id=? AND storage_key=?').bind(key, id, entry.key),
          env.DB.prepare('DELETE FROM data_restore_pages WHERE store_id=?').bind(id),
        ])
        const ready = await env.DB.prepare('SELECT id FROM data_stores WHERE id=? AND storage_key=?').bind(id, key).first()
        if (!ready) fail(503, 'restore_incomplete', 'Incomplete database backup')
        return db
      }
      part = await db.restore(part, page.payload)
    }
    fail(503, 'restore_pending', 'Restoring database. Retry to continue.')
  }
  return db
}

/** Attach the typed values to the page change in its own D1 transaction. A failed
 * compare-and-swap must never attach a patch to somebody else's revision. */
export function propertyPatch(env: ZugoidEnv, tableId: string, itemId: string, columns: { id: string; value: Scalar }[], mutationId?: string) {
  if (!columns.length) return []
  const patch = JSON.stringify(Object.fromEntries(columns.map(({ id, value }) => [id, value])))
  return [env.DB.prepare(`UPDATE data_store_changes SET patch=?
    WHERE seq=(SELECT MAX(seq) FROM data_store_changes WHERE table_id=? AND item_id=?)
    AND EXISTS(SELECT 1 FROM data_items WHERE id=? AND database_id=? AND mutation_id IS ?)`)
    .bind(patch, tableId, itemId, itemId, tableId, mutationId ?? null)]
}

const links = '(SELECT json_group_array(DISTINCT field_id) FROM database_item_links WHERE item_id=i.id) AS links'
const pageColumns = 'i.id,i.database_id,i.parent_id,i.deleted_at,i.title,i.position,i.version,i.created_by,i.created_at,i.updated_at,i.icon,i.cover,i.content'
const take = 64

function change(row: StoreRow, legacy?: (StoreField & { slot: string })[]): StoreChange {
  const values: StoreRow = row.patch ? JSON.parse(String(row.patch)) : {}
  if (legacy) for (const field of legacy) {
    if (isDatabaseSlot(field.type, field.slot)) values[field.id] = row[field.slot] ?? null
  }
  return {
    seq: Number(row.seq ?? 0), id: String(row.itemId ?? row.id), values,
    row: row.removed || !row.id ? null : { ...row, content: null, hasContent: Number(hasDocumentContent(String(row.content ?? ''))) },
  }
}

/** Drain committed changes in order. A crash before acknowledgement just replays
 * the same sequence. Legacy page slots are read only during the first import. */
export async function openTable(env: ZugoidEnv, id: string) {
  const db = await storeForTable(env, id)
  for (let round = 0; round < 24; round++) {
    const [fieldResult, pending] = await env.DB.batch([
      env.DB.prepare('SELECT id,type,slot FROM database_fields WHERE database_id=?').bind(id),
      env.DB.prepare(`SELECT c.seq,c.item_id AS itemId,c.patch,c.removed,${pageColumns},${links}
        FROM data_store_changes c LEFT JOIN data_items i ON i.id=c.item_id AND i.database_id=c.table_id
        WHERE c.table_id=? ORDER BY c.seq LIMIT ?`).bind(id, take),
    ])
    const fields = fieldResult!.results as (StoreField & { slot: string })[]
    const schema = fields.map(({ id, type }) => ({ id, type }))
    const changes = (pending!.results as StoreRow[]).map(row => change(row))
    const cursor = await db.sync(id, schema, changes)
    if (cursor !== null) {
      const seed = await env.DB.prepare(`SELECT i.*,${links} FROM data_items i WHERE database_id=? AND id>? ORDER BY id LIMIT ?`)
        .bind(id, cursor, take).all<StoreRow>()
      await db.sync(id, schema, seed.results.map(row => change(row, fields)), cursor)
      continue
    }
    const last = changes.at(-1)
    if (last) await env.DB.prepare('DELETE FROM data_store_changes WHERE table_id=? AND seq<=?').bind(id, last.seq).run()
    if (changes.length < take) return db
  }
  fail(503, 'data_pending', 'Finishing database import. Retry to continue.')
}

export async function storedValues(env: ZugoidEnv, tableId: string, id: string) {
  const db = await openTable(env, tableId)
  const [response] = await db.query(tableId, [{ sql: 'SELECT * FROM data_items WHERE id=?', values: [id] }])
  return response?.results[0]
}
