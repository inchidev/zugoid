import { archiveKey, signPart } from './data-archive-signature'
import type { DataArchiveIndex } from './data-archive'
import type { StoreRpc } from './data-store'
import { emptyUpdateRecord, readUpdateRecord, type UpdateCheckpoint } from './server-updates'
import { createTarStream, sqlIdentifier, sqlInsertStatements, textEntry, type TarEntry } from '../server/utils/backup-format'
type DatabaseStatement = {
  bind(...values: (string | number)[]): DatabaseStatement
  all<Row = Record<string, unknown>>(): Promise<{ results: Row[] }>
}
type DatabaseSession = { prepare(sql: string): DatabaseStatement }
type BackupDatabase = { withSession(bookmark: string): DatabaseSession }
type ByteStream = { getReader(): { read(): Promise<{ done: boolean; value?: Uint8Array }>; cancel(reason?: unknown): Promise<void>; releaseLock(): void } }
type BackupFiles = {
  list(options: { limit: number; cursor?: string; include: ('httpMetadata' | 'customMetadata')[] }): Promise<{ objects: { key: string; size: number; etag: string; uploaded: Date; storageClass?: string; httpMetadata?: unknown; customMetadata?: unknown }[]; truncated: boolean; cursor?: string }>
  get(key: string, options: { onlyIf: { etagMatches: string } }): Promise<{ key: string; body?: ByteStream } | null>
}
function portableStream(stream: ByteStream) {
  const reader = stream.getReader()
  return new ReadableStream<Uint8Array>({
    async pull(controller) { const next = await reader.read(); if (next.done) { reader.releaseLock(); controller.close() } else if (next.value) controller.enqueue(next.value) },
    async cancel(reason) { await reader.cancel(reason); reader.releaseLock() },
  })
}

type SchemaRow = {
  type: 'table' | 'index' | 'trigger' | 'view'
  name: string
  tableName: string
  sql: string
}

type TableColumn = { name: string }
type TableListRow = { name: string, type: string }

const DATABASE_PAGE_ROWS = 10

function statement(value: string) {
  const sql = value.trim()
  return sql.endsWith(';') ? sql : `${sql};`
}

function sqlPage(table: string, columns: string[], rows: Record<string, unknown>[]) {
  const inserts = rows.flatMap(row => sqlInsertStatements(table, columns, row))
  return `${inserts.join('\n')}\n`
}

function backupReadme(createdAt: string, version: string) {
  return `Zugoid manual backup

Created: ${createdAt}
Zugoid version: ${version}

Contents
- manifest.json describes the archive format.
- database/*.sql is a logical D1 export. Concatenate the fragments in filename order into one restore.sql, then import that entire file into an empty D1 database. Do not import fragments separately: foreign-key checks must stay deferred until all related rows are restored.
  Example: cat database/*.sql > restore.sql
  Import: npx wrangler d1 execute <database-name> --remote --file=restore.sql
- r2/*.json stores metadata for the adjacent numbered .bin object. The JSON field "key" is the original logical file key, for either R2 or basic KV storage. Restore payloads to R2/S3 by this key.
- Basic storage records are marked as copied and the restored backend is R2. Restoring payloads through the basic adapter instead rebuilds its physical index.
- The update journal keeps its schema and encrypted hook, but resets the operation and single-job capability on restore.
- summary.json is written last and records the completed table, row, and R2 object counts. If it is missing, discard the incomplete archive.

Security
This archive contains server messages, authentication records, and attachment bytes. Store it as sensitive data. Environment secrets such as AUTH_SECRET are not included and must be preserved separately.

Scope
Data databases have separate signed snapshots under data/. Keep the original TAR and AUTH_SECRET.
After restoring the Server catalog, sign in as Owner. In Server settings → Backups choose this TAR and restore each database independently. The SQL export alone does not contain standalone records.
Other Durable Object live state, KV tickets, running Agent turns, and external RealtimeKit data are not included. Keep the server idle while downloading for the most consistent snapshot.
`
}

async function schemaRows(database: DatabaseSession): Promise<SchemaRow[]> {
  const [schema, tableList] = await Promise.all([
    database.prepare(
      `SELECT type, name, tbl_name AS tableName, sql
       FROM sqlite_master
       WHERE type IN ('table', 'index', 'trigger', 'view')
         AND name NOT LIKE 'sqlite_%'
         AND sql IS NOT NULL
       ORDER BY CASE type WHEN 'table' THEN 0 WHEN 'index' THEN 1 WHEN 'trigger' THEN 2 ELSE 3 END, name`,
    ).all<SchemaRow>(),
    database.prepare('PRAGMA table_list').all<TableListRow>(),
  ])
  const shadowTables = new Set((tableList.results ?? [])
    .filter(table => table.type === 'shadow')
    .map(table => table.name))
  return (schema.results ?? []).filter(item => !item.name.startsWith('_cf_') && !item.tableName.startsWith('_cf_')
    && !shadowTables.has(item.name) && !shadowTables.has(item.tableName))
}

async function tableColumns(database: DatabaseSession, table: string) {
  const result = await database.prepare(`PRAGMA table_info(${sqlIdentifier(table)})`).all<TableColumn>()
  return (result.results ?? []).map(column => column.name)
}

async function backupSchema(database: DatabaseSession) {
  const schema = await schemaRows(database)
  const tables = schema.filter(item => item.type === 'table')
  if (tables.some(table => table.name === 'file_uploads') && (await database.prepare('SELECT id FROM file_uploads LIMIT 1').all()).results.length) throw new Error('A file upload is still in progress. Retry the backup after it completes.')
  // Foreign keys can reference UNIQUE alternate keys (OAuth client/resource IDs).
  // SQLite needs those indexes when preparing inserts, even with deferred checks.
  const uniqueIndexes = schema.filter(item => item.type === 'index' && /^\s*CREATE\s+UNIQUE\s+INDEX\b/iu.test(item.sql))
  const earlyIndexes = new Set(uniqueIndexes.map(item => item.name))
  const deferred = schema.filter(item => item.type !== 'table' && !earlyIndexes.has(item.name))
  return { tables, uniqueIndexes, deferred }
}

function portableRow(name: string, row: Record<string, unknown>, update: boolean, archives?: Map<string, string>) {
  // A rollback on the same Server keeps every original physical reference.
  if (update && name !== 'server_update_control') return row
  // Payloads are restored by logical key. Never require the source namespace's physical KV keys.
  if (name === 'data_stores') {
    if (String(row.storage_key).startsWith('purge:')) throw new Error('Finish the pending database deletion before backing up.')
    if (String(row.storage_key).startsWith('restore:')) throw new Error('Finish database recovery before backing up again.')
    const archive = archives ? archives.get(String(row.id)) : crypto.randomUUID()
    if (!archive) throw new Error('Database catalog changed during snapshot')
    return { ...row, storage_key: 'restore:' + archive }
  }
  if (name === 'file_objects') return { ...row, copied: 1 }
  if (name === 'server_settings' && row.key === 'storage.backend') return { ...row, value: 'r2' }
  if (name === 'server_settings' && row.key === 'storage.migration') return { ...row, value: '' }
  if (name !== 'server_update_control') return row
  // Restoring a backup must never revive an in-flight Build or its capability.
  const saved = readUpdateRecord(String(row.payload))
  return { ...row, revision: 1, payload: JSON.stringify({ ...emptyUpdateRecord(), hook: saved.hook }) }
}

type BackupEnv = { checkpoint?: UpdateCheckpoint; DB: BackupDatabase; FILES?: BackupFiles; DATA_DO?: DurableObjectNamespace; AUTH_SECRET?: string }

async function* backupEntries(env: BackupEnv, createdAt: string, version: string, position: { offset: number }): AsyncGenerator<TarEntry> {
  const modifiedAt = new Date(createdAt)
  const update = env.checkpoint
  if (update) {
    const database = update.scope === 'core' ? { format: 'ordered-sql-fragments-v1', path: 'database/' } : undefined
    yield textEntry('README.txt', [
      'Zugoid update checkpoint. This archive cannot restore a Server on a new host.',
      'Use the previous published Worker release with the original bindings, secrets, files and Data stores.',
      database ? 'Recover the Server D1 from database/ in filename order before restarting the previous release.' : 'No D1 migration was required. No database or files were copied.',
    ].join('\n'), modifiedAt)
    yield textEntry('manifest.json', JSON.stringify({ schemaVersion: 2, product: 'zugoid', createdAt, update, database }), modifiedAt)
    if (!database) {
      yield textEntry('summary.json', JSON.stringify({ scope: update.scope, completedAt: createdAt, tables: 0, databaseRows: 0, r2Objects: 0, r2Bytes: 0 }), modifiedAt)
      return
    }
  }
  const database = env.DB.withSession('first-primary')
  const { tables, uniqueIndexes, deferred } = await backupSchema(database)
  let databaseRows = 0
  const index: DataArchiveIndex[] = []
  let r2Objects = 0
  let r2Bytes = 0

  if (!update) yield textEntry('README.txt', backupReadme(createdAt, version), modifiedAt)
  if (!update) yield textEntry('manifest.json', `${JSON.stringify({
    schemaVersion: 1,
    product: 'zugoid',
    zugoidVersion: version,
    createdAt,
    database: { format: 'ordered-sql-fragments-v1', path: 'database/' },
    data: { format: 'signed-sqlite-parts-v1', path: 'data/' },
    r2: { format: 'numbered-object-pairs-v1', path: 'r2/' },
  }, null, 2)}\n`, modifiedAt)

  const tableSchema = [...tables, ...uniqueIndexes].map(item => statement(item.sql)).join('\n\n')
  yield textEntry('database/000000-schema.sql', `PRAGMA defer_foreign_keys=ON;\n${tableSchema}\n`, modifiedAt)

  for (let tableIndex = 0; tableIndex < tables.length; tableIndex += 1) {
    const table = tables[tableIndex]!
    const columns = await tableColumns(database, table.name)
    if (!columns.length) continue
    let offset = 0
    let page = 0
    while (true) {
      const result = await database.prepare(
        `SELECT * FROM ${sqlIdentifier(table.name)} LIMIT ? OFFSET ?`,
      ).bind(DATABASE_PAGE_ROWS, offset).all<Record<string, unknown>>()
      const rows = (result.results ?? []).map(row => {
        return portableRow(table.name, row, Boolean(update))
      })
      if (!rows.length) break
      page += 1
      databaseRows += rows.length
      const path = `database/${String(tableIndex + 1).padStart(6, '0')}-${String(page).padStart(6, '0')}.sql`
      yield textEntry(path, sqlPage(table.name, columns, rows), modifiedAt)
      if (!update && table.name === 'data_stores') {
        if (!env.DATA_DO || !env.AUTH_SECRET) throw new Error('Database backups require DATA_DO and AUTH_SECRET')
        const signingKey = await archiveKey(env.AUTH_SECRET)
        const serverId = (await database.prepare('SELECT id FROM server_identity WHERE singleton=1').all<{ id: string }>()).results[0]!.id
        for (const [i, row] of result.results.entries()) {
          const archive = String(rows[i]!.storage_key).slice('restore:'.length)
          const db = env.DATA_DO.getByName(String(row.storage_key)) as unknown as StoreRpc
          const snapshot = await db.snapshot()
          const storeId = String(row.id)
          const start = position.offset
          const sizes: number[] = []
          const partEntry = async (payload: string) => {
            const part = sizes.length
            const envelope = await signPart(signingKey, archive, part, payload)
            const entry = textEntry(`data/${archive}/${String(part).padStart(8, '0')}.json`, JSON.stringify(envelope), modifiedAt)
            sizes.push(entry.size)
            return entry
          }
          yield await partEntry(JSON.stringify(snapshot))
          for (const table of snapshot.tables) {
            let after = ''
            for (;;) {
              const chunk = await db.chunk(snapshot.revision, table.id, after)
              if (!chunk.rows.length) break
              yield await partEntry(JSON.stringify(chunk))
              after = String(chunk.rows.at(-1)![0])
            }
          }
          const tables = (await database.prepare(`SELECT d.name FROM database_definitions d JOIN data_store_tables t ON d.id=t.table_id
            WHERE t.store_id=? ORDER BY d.created_at,d.id`).bind(storeId).all<{ name: string }>()).results.map(t => t.name)
          const current = await database.prepare('SELECT 1 FROM data_stores WHERE id=? AND storage_key=? AND catalog_revision=?')
            .bind(storeId, String(row.storage_key), String(row.catalog_revision)).all()
          if (!current.results.length || (await db.snapshot()).revision !== snapshot.revision) throw new Error('Database changed during backup. Retry while idle.')
          const manifest = { archive, storeId, serverId, createdAt, tables, catalog: row.catalog_revision, parts: sizes.length }
          const ticket = await signPart(signingKey, archive, -1, JSON.stringify(manifest))
          index.push({ start, sizes, ticket })
          yield textEntry(`data/${archive}/manifest.json`, JSON.stringify(ticket), modifiedAt)
        }
      }
      offset += rows.length
      if (rows.length < DATABASE_PAGE_ROWS) break
    }
  }

  const deferredSchema = deferred.map(item => statement(item.sql)).join('\n\n')
  yield textEntry('database/999999-indexes.sql', `${deferredSchema}\n`, modifiedAt)

  let cursor: string | undefined
  if (!update && env.FILES) do {
    const listed = await env.FILES.list({
      limit: 1000,
      cursor,
      include: ['httpMetadata', 'customMetadata'],
    })
    for (const object of listed.objects) {
      r2Objects += 1
      r2Bytes += object.size
      const sequence = String(r2Objects).padStart(8, '0')
      const metadata = {
        key: object.key,
        size: object.size,
        etag: object.etag,
        uploadedAt: object.uploaded.toISOString(),
        storageClass: object.storageClass,
        httpMetadata: object.httpMetadata,
        customMetadata: object.customMetadata,
      }
      yield textEntry(`r2/${sequence}.json`, `${JSON.stringify(metadata, null, 2)}\n`, modifiedAt)

      const body = await env.FILES.get(object.key, { onlyIf: { etagMatches: object.etag } })
      if (!body?.body) throw new Error(`R2 object changed while backing up: ${object.key}`)
      yield {
        path: `r2/${sequence}.bin`,
        size: object.size,
        modifiedAt: object.uploaded,
        body: portableStream(body.body),
      }
    }
    cursor = listed.truncated ? listed.cursor : undefined
  } while (cursor)

  const dataIndexOffset = position.offset
  if (!update) yield textEntry('data/index.json', JSON.stringify(index), modifiedAt)
  yield textEntry('summary.json', `${JSON.stringify({
    ...(update ? { scope: update.scope } : { dataIndexOffset }),
    completedAt: new Date().toISOString(),
    tables: tables.length,
    databaseRows,
    r2Objects,
    r2Bytes,
  }, null, 2)}\n`, new Date())
}

// Offsets let the browser seek straight to one Database even in a multi-GB TAR.
async function* indexedEntries(env: BackupEnv, createdAt: string, version: string) {
  const position = { offset: 0 }
  for await (const entry of backupEntries(env, createdAt, version, position)) {
    position.offset += 512 + Math.ceil(entry.size / 512) * 512
    yield entry
  }
}

export function createStorageBackup(database: BackupDatabase, files: BackupFiles | undefined, createdAt: string, version: string, DATA_DO?: DurableObjectNamespace, AUTH_SECRET?: string, checkpoint?: UpdateCheckpoint) {
  return createTarStream(indexedEntries({ DB: database, FILES: files, DATA_DO, AUTH_SECRET, checkpoint }, createdAt, version))
}

// Alarm-sized pages using the same portable rows, FK ordering and SQL escaping
// as the streamed TAR. Positions are committed together with their block IDs.
export type SqlCursor = { table: number; offset: number; rows: number; tables: number; bookmark?: string }
// Keep the expression tree shallow even for wide tables on D1.
function rowBytes(columns: string[]): string {
  if (columns.length === 1) return `coalesce(length(cast(${sqlIdentifier(columns[0]!)} as blob)),0)`
  if (!columns.length) throw new Error('Missing snapshot columns')
  const middle = Math.floor(columns.length / 2)
  return `(${rowBytes(columns.slice(0, middle))} + ${rowBytes(columns.slice(middle))})`
}

export async function* snapshotSql(db: D1Database, archives: Map<string, string>, cursor: SqlCursor, sameServer = false) {
  const database = db.withSession(cursor.bookmark || 'first-primary')
  const { tables, uniqueIndexes, deferred } = await backupSchema(database)
  if (cursor.table < 0) {
    cursor.tables = tables.length
    cursor.table = 0
    yield 'PRAGMA defer_foreign_keys=ON;\n' + [...tables, ...uniqueIndexes].map(item => statement(item.sql)).join('\n\n') + '\n'
  }
  if (tables.length !== cursor.tables) throw new Error('The Server schema changed during backup')
  let queries = 0
  while (cursor.table < tables.length && queries < 90) {
    const table = tables[cursor.table]!
    const columns = await tableColumns(database, table.name)
    queries++
    // Cap bytes as well as rows. Always include the first row even if it
    // alone exceeds the budget. A short byte-limited page is not end of table.
    // At D1's column limit there is no slot for a running byte count.
    const wide = columns.length >= 100
    const limit = wide ? DATABASE_PAGE_ROWS : 64, budget = 512 * 1024
    const size = rowBytes(columns)
    let counter = '__snapshot_bytes'
    while (columns.some(name => name.toLowerCase() === counter)) counter += '_'
    const names = columns.map(sqlIdentifier).join(', ')
    const source = `SELECT ${names} FROM ${sqlIdentifier(table.name)} LIMIT ? OFFSET ?`
    const page = database.prepare(wide ? source : `SELECT * FROM (
      SELECT *, sum(${size}) OVER (ROWS UNBOUNDED PRECEDING) AS ${counter}
      FROM (${source})
    ) WHERE ${counter} - ${size} < ?`)
    while (queries < 90) {
      const query = wide ? page.bind(limit, cursor.offset) : page.bind(limit, cursor.offset, budget)
      const { results } = await query.all<Record<string, unknown>>()
      queries++
      cursor.rows += results.length
      cursor.offset += results.length
      const done = results.length < limit && Number(results.at(-1)?.[counter] ?? 0) < budget
      if (done) { cursor.table++; cursor.offset = 0 }
      if (results.length) yield sqlPage(table.name, columns, results.map(row => portableRow(table.name, row, sameServer, archives)))
      if (done) break
    }
  }
  cursor.bookmark = database.getBookmark?.() ?? undefined
  if (cursor.table === tables.length) {
    cursor.table++
    yield deferred.map(item => statement(item.sql)).join('\n\n') + '\n'
  }
}
