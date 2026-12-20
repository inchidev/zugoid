import { z } from 'zod'
import type { ZugoidEnv } from '../../workers/env'
import { sha256Hex } from '../../shared/server-settings'
import { DEFAULT_SPACE_ID } from '../../shared/spaces'
import { fail } from './cf'

const request = z.object({
  key: z.string().regex(/^[a-zA-Z0-9_.:-]{1,160}$/),
  write: z.object({ revision: z.number().int().nonnegative().max(2147483646), value: z.record(z.string(), z.unknown()) }).strict().optional(),
}).strict()

// A machine credential can access just its own Data table. No member session,
// arbitrary table IDs, SQL, chat access or user impersonation.
export function requireDataKey(env: ZugoidEnv, authorization: string | undefined) {
  const expected = env.PARTNER_DATA_KEY
  if (!expected || expected.length < 32 || !authorization?.startsWith('Bearer ')) fail(403, 'forbidden', 'Data credential required')
  const supplied = authorization.slice(7)
  let diff = supplied.length ^ expected.length
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ (supplied.charCodeAt(i) || 0)
  if (diff) fail(403, 'forbidden', 'Invalid Data credential')
}

async function identity(value: string) {
  const h = await sha256Hex(value)
  return [h.slice(0, 8), h.slice(8, 12), '4' + h.slice(13, 16), '8' + h.slice(17, 20), h.slice(20, 32)].join('-')
}

export async function partnerData(env: ZugoidEnv, input: unknown) {
  const parsed = request.safeParse(input)
  if (!parsed.success) fail(400, 'bad_request', 'Invalid record')
  const { key, write } = parsed.data
  const db = env.DB
  const server = await db.prepare('SELECT id,owner_id AS owner FROM server').first<{ id: string; owner: string }>()
  if (!server) fail(503, 'not_ready', 'Server not ready')
  const table = await identity('partner-data:' + server.id)
  const id = await identity(table + ':' + key)
  const now = new Date().toISOString()
  const collection = () => db.prepare(`SELECT d.deleted_at,d.archived_at,s.storage_key FROM database_definitions d
    LEFT JOIN data_store_tables t ON t.table_id=d.id AND t.store_id=d.id LEFT JOIN data_stores s ON s.id=t.store_id
    WHERE d.id=? AND d.space_id=?`)
    .bind(table, DEFAULT_SPACE_ID).first()
  let catalog = await collection()
  if (!catalog && !write) return { revision: 0, value: null }
  if (!catalog) {
    await db.batch([
      db.prepare('INSERT INTO database_definitions(id,space_id,name,created_by,created_at,updated_at) VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING')
        .bind(table, DEFAULT_SPACE_ID, 'Partner records ' + table.slice(0, 8), server.owner, now, now),
      db.prepare('INSERT OR IGNORE INTO data_stores(id,storage_key) VALUES(?,?)').bind(table, crypto.randomUUID()),
      db.prepare('INSERT OR IGNORE INTO data_store_tables(table_id,store_id) VALUES(?,?)').bind(table, table),
    ])
    catalog = await collection()
  }
  if (!catalog || catalog.deleted_at || catalog.archived_at || typeof catalog.storage_key !== 'string' || catalog.storage_key.startsWith('restore:')) fail(409, 'data_unavailable', 'Table unavailable')
  // Native Data pages. The regular Data triggers update counts and enqueue the
  // store change in the same transaction. Escape all markup, including rich text.
  if (write) {
    const json = JSON.stringify(write.value)
    if (new TextEncoder().encode(json).length > 65536) fail(413, 'too_large', 'Record exceeds 64 KiB')
    const content = '<pre>' + json.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;') + '</pre>'
    const valid = 'EXISTS (SELECT 1 FROM database_definitions d JOIN data_store_tables t ON t.table_id=d.id AND t.store_id=d.id JOIN data_stores s ON s.id=t.store_id WHERE d.id=? AND d.space_id=? AND d.deleted_at IS NULL AND d.archived_at IS NULL AND s.storage_key NOT LIKE \'restore:%\')'
    const result = write.revision === 0
      ? await db.prepare(`INSERT INTO data_items(id,space_id,database_id,title,content,created_by,created_at,updated_at)
        SELECT ?,?,?,?,?,?,?,? WHERE ${valid} ON CONFLICT(id) DO NOTHING RETURNING version`)
        .bind(id, DEFAULT_SPACE_ID, table, key, content, server.owner, now, now, table, DEFAULT_SPACE_ID).first()
      : await db.prepare(`UPDATE data_items SET content=?,version=version+1,updated_at=?,mutation_id=?
        WHERE id=? AND database_id=? AND space_id=? AND version=? AND deleted_at IS NULL AND ${valid} RETURNING version`)
        .bind(content, now, crypto.randomUUID(), id, table, DEFAULT_SPACE_ID, write.revision, table, DEFAULT_SPACE_ID).first()
    if (result) return { revision: write.revision + 1, value: write.value, saved: true }
  }
  const row = await db.prepare('SELECT version,content,deleted_at FROM data_items WHERE id=? AND database_id=? AND space_id=?')
    .bind(id, table, DEFAULT_SPACE_ID).first<{ version: number; content: string; deleted_at: string | null }>()
  if (!row) return { revision: 0, value: null, saved: false }
  if (row.deleted_at || !row.content.startsWith('<pre>') || !row.content.endsWith('</pre>')) fail(409, 'data_unavailable', 'Record unavailable')
  const value = JSON.parse(row.content.slice(5, -6).replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&'))
  return { revision: row.version, value, saved: false }
}
