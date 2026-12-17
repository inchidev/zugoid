import { fieldColumn, storageId, type RowBatch, type RowReceipt, type RowUpdate, type Scalar, type StoreChange, type StoreChunk, type StoreField, type StoreQuery, type StoreRow, type StoreSnapshot, type StoreTable } from '../shared/data-store'

const physical = (table: StoreTable) => 't_' + storageId(table.id)
const pageColumns = ['id', 'database_id', 'parent_id', 'deleted_at', 'title', 'position', 'version', 'created_by', 'created_at', 'updated_at', 'icon', 'cover', 'hasContent', 'links']
const metadata = [...pageColumns, 'native', 'request', 'digest', 'relations', 'editor']

/** One instance per Database. Schema, applied sequence and rows commit atomically. */
export class DataSqlite {
  constructor(private storage: DurableObjectStorage) {}
  private get sql() { return this.storage.sql }
  private state(): StoreSnapshot {
    return this.storage.kv.get<StoreSnapshot>('schema') ?? { revision: 0, tables: [] }
  }

  // Refuse stale writes between the last revision check and the catalog swap.
  // A lost response cannot leave the old database frozen permanently.
  fence(revision: number) {
    if (this.state().revision !== revision) return false
    this.storage.kv.put('fence', Date.now() + 60_000)
    return true
  }

  private writable() {
    if ((this.storage.kv.get<number>('fence') ?? 0) > Date.now()) throw new Error('Switching database. Reload and retry.')
  }

  private createTable(table: StoreTable) {
    const name = physical(table)
    this.sql.exec(`CREATE TABLE ${name}(id TEXT PRIMARY KEY, database_id TEXT, parent_id TEXT, deleted_at TEXT,
      title TEXT NOT NULL, position INTEGER, version INTEGER, created_by TEXT, created_at TEXT, updated_at TEXT,
      icon TEXT, cover TEXT, hasContent INTEGER, links TEXT, native INTEGER NOT NULL DEFAULT 0,
      request TEXT, digest TEXT, relations TEXT, editor TEXT);
      CREATE UNIQUE INDEX ${name}_receipt ON ${name}(created_by,request) WHERE request IS NOT NULL;
      CREATE INDEX ${name}_pages ON ${name}(parent_id) WHERE native=0 AND deleted_at IS NULL;
      CREATE INDEX ${name}_order ON ${name}(deleted_at,position);
      CREATE INDEX ${name}_title ON ${name}(deleted_at,title COLLATE NOCASE,position)`)
  }

  private addField(table: StoreTable, field: StoreField) {
    const name = physical(table)
    const key = fieldColumn(field.id)
    const type = field.type === 'number' ? 'REAL' : field.type === 'boolean' ? 'INTEGER' : 'TEXT'
    this.sql.exec(`ALTER TABLE ${name} ADD COLUMN ${key} ${type};
      CREATE INDEX ${name}_${key} ON ${name}(deleted_at,${key} COLLATE NOCASE,position)`)
  }

  // Split wide rows below SQLite's parameter limit, inside the caller's transaction.
  private write(name: string, cols: string[], values: Scalar[]) {
    const first = cols.slice(0, 80)
    this.sql.exec(`INSERT INTO ${name}(${first}) VALUES (${first.map(() => '?')})
      ON CONFLICT(id) DO UPDATE SET ${first.slice(1).map(k => k + '=excluded.' + k)}`, ...values.slice(0, 80))
    for (let start = 80; start < cols.length; start += 80) {
      const set = cols.slice(start, start + 80).map(k => k + '=?')
      this.sql.exec(`UPDATE ${name} SET ${set} WHERE id=?`, ...values.slice(start, start + 80), values[0]!)
    }
  }

  sync(id: string, fields: StoreField[], changes: StoreChange[], seed?: string) {
    return this.storage.transactionSync(() => {
      const state = this.state()
      let table = state.tables.find(t => t.id === id)
      let dirty = false
      if (!table) {
        table = { id, fields: [], seq: 0, count: 0, cursor: '' }
        this.createTable(table)
        state.tables.push(table)
        dirty = true
      }
      const name = physical(table)
      const known = new Set(table.fields.map(f => f.id))
      for (const field of fields) {
        if (field.type === 'relation' || known.has(field.id)) continue
        this.addField(table, field)
        table.fields.push(field)
        known.add(field.id)
        dirty = true
      }
      // A stale importer or a delayed retry must never overwrite a newer revision.
      if (seed !== undefined && table.cursor !== seed) return table.cursor
      if (seed !== undefined) {
        table.cursor = changes.at(-1)?.id ?? null
        dirty = true
      }
      for (const change of changes) {
        if (seed === undefined && table.cursor !== null) break
        if (seed === undefined && change.seq <= table.seq) continue
        if (seed === undefined) table.seq = change.seq
        dirty = true
        const row = change.row
        if (!row) {
          this.remove(name, table, change.id)
          continue
        }
        const keys = Object.keys(change.values).filter(key => known.has(key))
        const cols = [...pageColumns, 'native', ...keys.map(fieldColumn)]
        const values = [...pageColumns.map(k => row[k] ?? null), 0, ...keys.map(k => change.values[k]!)]
        // A page can point to ordinary rows that have no D1 foreign key.
        const [prior] = this.sql.exec<StoreRow>(`SELECT relations FROM ${name} WHERE id=?`, change.id).toArray()
        if (prior?.relations || change.relations) {
          const relations: Record<string, string[]> = { ...JSON.parse(String(prior?.relations ?? '{}')), ...change.relations }
          const linked = Object.keys(relations).filter(k => relations[k]!.length)
          values[cols.indexOf('links')] = JSON.stringify([...JSON.parse(String(row.links ?? '[]')), ...linked])
          cols.push('relations')
          values.push(JSON.stringify(relations))
        }
        this.write(name, cols, values)
      }
      if (dirty) {
        this.writable()
        state.revision++
        this.storage.kv.put('schema', state)
      }
      return table.cursor
    })
  }

  private mutate<T>(id: string, change: (name: string, table: StoreTable) => T): T {
    return this.storage.transactionSync(() => {
      const state = this.state()
      const table = state.tables.find(t => t.id === id)
      if (!table || table.cursor !== null) throw new Error('Table not ready')
      this.writable()
      const result = change(physical(table), table)
      state.revision++
      this.storage.kv.put('schema', state)
      return result
    })
  }

  counts() {
    return Object.fromEntries(this.state().tables.map(t => [t.id, t.count]))
  }

  /** One receipt per atomic batch, held on the first row. Replays recover the same
   * addresses without a second index or an RPC for each record. */
  append(id: string, batch: RowBatch): RowReceipt {
    const { rows, actor, now, key, digest } = batch
    if (!rows.length || rows.length > 1000 || (key && !digest)) throw new Error('Invalid batch')
    return this.mutate(id, (name, table) => {
      const addresses = (prefix: string) => rows.map((_, i) => prefix + '-' + i)
      if (key) {
        const [prior] = this.sql.exec<StoreRow>(`SELECT id,digest FROM ${name} WHERE created_by=? AND request=?`, actor, key).toArray()
        if (prior) return prior.digest === digest ? { ids: addresses(String(prior.id).slice(0, -2)), replay: true } : { conflict: true }
      }
      const prefix = 'r~' + id + '~' + crypto.randomUUID().replaceAll('-', '')
      const ids = addresses(prefix)
      const fields = table.fields.filter(field => rows.some(row => Object.hasOwn(row.values, field.id)))
      const keys = fields.map(field => fieldColumn(field.id))
      const [last] = this.sql.exec<StoreRow>(`SELECT position FROM ${name} WHERE deleted_at IS NULL ORDER BY position DESC LIMIT 1`).toArray()
      const base = Number(last?.position ?? 0)
      const encoded = rows.map((row, i) => {
        const links = Object.keys(row.relations).filter(k => row.relations[k]!.length)
        return [ids[i], row.title, base + (i + 1) * 1024, links.length ? JSON.stringify(links) : null,
          links.length ? JSON.stringify(row.relations) : null, ...fields.map(f => row.values[f.id] ?? null)]
      })
      const extract = (i: number) => `json_extract(value,'$[${i}]')`
      // json_each keeps both SQL size and bind count independent of the row count.
      this.sql.exec(`INSERT INTO ${name}(database_id,created_by,created_at,updated_at,version,native,request,digest,
        id,title,position,links,relations${keys.length ? ',' + keys.join(',') : ''})
        SELECT ?,?,?,?,1,1,CASE WHEN key=0 THEN ? END,CASE WHEN key=0 THEN ? END,
          ${encoded[0]!.map((_, i) => extract(i)).join(',')} FROM json_each(?)`,
      id, actor, now, now, key ?? null, digest ?? null, JSON.stringify(encoded))
      table.count += rows.length
      return { ids, replay: false }
    })
  }

  edit(id: string, patch: RowUpdate) {
    return this.mutate(id, (name, table) => {
      const [row] = this.sql.exec<StoreRow>(`SELECT * FROM ${name} WHERE id=? AND version=? AND native=1 AND deleted_at IS NULL`,
        patch.id, patch.version).toArray()
      if (!row) return null
      const relations: Record<string, string[]> = { ...JSON.parse(String(row.relations ?? '{}')), ...patch.relations }
      row.relations = JSON.stringify(relations)
      row.links = JSON.stringify(Object.keys(relations).filter(key => relations[key]!.length))
      row.title = patch.title ?? row.title!
      row.position = patch.position ?? row.position!
      row.updated_at = patch.now
      row.editor = patch.actor
      row.version = patch.version + 1
      const keys = [...metadata]
      for (const field of table.fields) if (Object.hasOwn(patch.values, field.id)) {
        const key = fieldColumn(field.id)
        row[key] = patch.values[field.id]!
        keys.push(key)
      }
      this.write(name, keys, keys.map(k => row[k] ?? null))
      return row
    })
  }

  // Retain only the receipt anchor. Removing it would make a retry recreate a purged batch.
  private remove(name: string, table: StoreTable, id: string) {
    const [row] = this.sql.exec(`SELECT request FROM ${name} WHERE id=?`, id).toArray()
    if (!row?.request) {
      this.sql.exec(`DELETE FROM ${name} WHERE id=?`, id)
      return
    }
    const clear = ['parent_id','icon','cover','links','relations','editor', ...table.fields.map(f => fieldColumn(f.id))]
    this.sql.exec(`UPDATE ${name} SET native=-1,deleted_at='purged',title='',${clear.map(k => k + '=NULL')} WHERE id=?`, id)
  }

  transition(id: string, row: string, version: number, action: 'attach' | 'trash' | 'restore' | 'purge', now: string) {
    return this.mutate(id, (name, table) => {
      const deleted = action === 'restore' || action === 'purge'
      const where = `WHERE id=? AND version=? AND native=1 AND deleted_at IS ${deleted ? 'NOT ' : ''}NULL RETURNING id`
      if (action === 'purge') {
        if (!this.sql.exec(`SELECT 1 FROM ${name} WHERE id=? AND version=? AND native=1 AND deleted_at IS NOT NULL`, row, version).toArray().length) return false
        this.remove(name, table, row)
        return true
      }
      const changed = action === 'attach'
          ? this.sql.exec(`UPDATE ${name} SET native=2 ${where}`, row, version)
          : this.sql.exec(`UPDATE ${name} SET deleted_at=?,updated_at=?,version=version+1 ${where}`, deleted ? null : now, now, row, version)
      if (!changed.toArray().length) return false
      table.count += deleted ? 1 : -1
      return true
    })
  }

  // Only the Server query builder has this binding. No query text crosses the public API.
  query(id: string, queries: StoreQuery[]) {
    const table = this.state().tables.find(t => t.id === id)
    if (!table || table.cursor !== null) throw new Error('Table not ready')
    return queries.map(({ sql, values, addRowCount }) => {
      const name = physical(table)
      const source = addRowCount ? name + ' INDEXED BY ' + name + '_pages' : name
      const results = this.sql.exec<StoreRow>(sql.replaceAll('FROM data_items', 'FROM ' + source), ...values).toArray()
      if (addRowCount && results[0]) results[0].total = Number(results[0].total) + table.count
      return { results }
    })
  }

  drop(id: string, fieldId?: string) {
    this.storage.transactionSync(() => {
      this.writable()
      const state = this.state()
      const table = state.tables.find(t => t.id === id)
      if (!table) return
      const name = physical(table)
      if (fieldId) {
        if (!table.fields.some(f => f.id === fieldId)) return
        const key = fieldColumn(fieldId)
        this.sql.exec(`DROP INDEX ${name}_${key}; ALTER TABLE ${name} DROP COLUMN ${key}`)
        table.fields = table.fields.filter(f => f.id !== fieldId)
      } else {
        this.sql.exec(`DROP TABLE ${name}`)
        state.tables = state.tables.filter(t => t.id !== id)
      }
      state.revision++
      this.storage.kv.put('schema', state)
    })
  }
  snapshot() { return this.state() }

  chunk(revision: number, id: string, after: string): StoreChunk {
    const state = this.state()
    const table = state.tables.find(t => t.id === id)
    if (!table || revision !== state.revision) throw new Error('Data changed during backup. Retry while idle.')
    // The schema fixes column order. Store field names once per table, not per row.
    const keys = [...metadata, ...table.fields.map(f => fieldColumn(f.id))]
    const rows: Scalar[][] = []
    let bytes = 0
    for (const row of this.sql.exec<StoreRow>(`SELECT * FROM ${physical(table)} WHERE id > ? ORDER BY id LIMIT 1000`, after)) {
      const values = keys.map(k => row[k] ?? null)
      rows.push(values)
      bytes += JSON.stringify(values).length
      if (bytes >= 256000) break
    }
    return { table: id, rows }
  }

  progress() { return this.storage.kv.get<number>('next') ?? 0 }

  // Signed, ordered parts go directly into the destination database. A retry
  // observes either the whole previous batch or none of it, even after eviction.
  restore(first: number, payloads: string[]) {
    return this.storage.transactionSync(() => {
      const next = this.progress()
      if (first !== next) return next
      let state = this.state()
      for (const [index, payload] of payloads.entries()) {
        if (first + index === 0) {
          if (this.storage.kv.get('schema')) throw new Error('Recovery target already in use')
          state = JSON.parse(payload) as StoreSnapshot
          for (const table of state.tables) {
            table.seq = 0
            this.createTable(table)
            for (const field of table.fields) this.addField(table, field)
          }
          this.storage.kv.put('schema', state)
          continue
        }
        const chunk = JSON.parse(payload) as StoreChunk
        const table = state.tables.find(t => t.id === chunk.table)
        if (!table) throw new Error('Unknown backup table')
        const keys = [...metadata, ...table.fields.map(f => fieldColumn(f.id))]
        if (chunk.rows.some(row => row.length !== keys.length || typeof row[0] !== 'string')) throw new Error('Invalid Data backup row')
        const select = keys.map((_, i) => `json_extract(value,'$[${i}]')`)
        this.sql.exec(`INSERT INTO ${physical(table)}(${keys}) SELECT ${select} FROM json_each(?)`, JSON.stringify(chunk.rows))
      }
      this.storage.kv.put('next', next + payloads.length)
      return next + payloads.length
    })
  }
}
