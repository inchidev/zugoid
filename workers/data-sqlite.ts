import { fieldColumn, storageId, type Scalar, type StoreChange, type StoreChunk, type StoreField, type StoreQuery, type StoreRow, type StoreSnapshot, type StoreTable } from '../shared/data-store'

const physical = (table: StoreTable) => 't_' + storageId(table.id)
const metadata = ['id', 'database_id', 'parent_id', 'deleted_at', 'title', 'position', 'version', 'created_by', 'created_at', 'updated_at', 'icon', 'cover', 'hasContent', 'links']

/** One instance per Database. Schema, applied sequence and rows commit atomically. */
export class DataSqlite {
  constructor(private storage: DurableObjectStorage) {}
  private get sql() { return this.storage.sql }
  private state(): StoreSnapshot {
    return this.storage.kv.get<StoreSnapshot>('schema') ?? { revision: 0, tables: [] }
  }

  private createTable(table: StoreTable) {
    const name = physical(table)
    this.sql.exec(`CREATE TABLE ${name}(id TEXT PRIMARY KEY, database_id TEXT, parent_id TEXT, deleted_at TEXT,
      title TEXT NOT NULL, position INTEGER, version INTEGER, created_by TEXT, created_at TEXT, updated_at TEXT,
      icon TEXT, cover TEXT, hasContent INTEGER, links TEXT);
      CREATE INDEX ${name}_order ON ${name}(deleted_at,position,created_at,id);
      CREATE INDEX ${name}_title ON ${name}(deleted_at,title COLLATE NOCASE,position,created_at,id)`)
  }

  private addField(table: StoreTable, field: StoreField) {
    const name = physical(table)
    const key = fieldColumn(field.id)
    const type = field.type === 'number' ? 'REAL' : field.type === 'boolean' ? 'INTEGER' : 'TEXT'
    this.sql.exec(`ALTER TABLE ${name} ADD COLUMN ${key} ${type};
      CREATE INDEX ${name}_${key} ON ${name}(deleted_at,${key} COLLATE NOCASE,position,created_at,id)`)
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
        table = { id, fields: [], seq: 0, cursor: '' }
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
          this.sql.exec(`DELETE FROM ${name} WHERE id=?`, change.id)
          continue
        }
        const keys = Object.keys(change.values).filter(key => known.has(key))
        const cols = [...metadata, ...keys.map(fieldColumn)]
        const values = [...metadata.map(k => row[k] ?? null), ...keys.map(k => change.values[k]!)]
        this.write(name, cols, values)
      }
      if (dirty) {
        state.revision++
        this.storage.kv.put('schema', state)
      }
      return table.cursor
    })
  }

  // Only the Server query builder has this binding. No query text crosses the public API.
  query(id: string, queries: StoreQuery[]) {
    const table = this.state().tables.find(t => t.id === id)
    if (!table || table.cursor !== null) throw new Error('Table not ready')
    return queries.map(({ sql, values }) => ({
      results: this.sql.exec<StoreRow>(sql.replaceAll('FROM data_items', 'FROM ' + physical(table)), ...values).toArray(),
    }))
  }

  drop(id: string, fieldId?: string) {
    this.storage.transactionSync(() => {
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
    const rows = []
    let bytes = 0
    for (const row of this.sql.exec<StoreRow>(`SELECT * FROM ${physical(table)} WHERE id > ? ORDER BY id LIMIT 500`, after)) {
      rows.push(row)
      bytes += JSON.stringify(row).length
      if (bytes >= 32000) break
    }
    return { table: id, rows }
  }

  // A restored catalog always names a fresh object. Progress and rows commit together.
  restore(part: number, payload: string) {
    return this.storage.transactionSync(() => {
      const next = this.storage.kv.get<number>('next') ?? 0
      if (next !== part) return next
      if (part === 0) {
        if (this.storage.kv.get('schema')) throw new Error('Recovery target already in use')
        const state = JSON.parse(payload) as StoreSnapshot
        for (const table of state.tables) {
          table.seq = 0
          this.createTable(table)
          for (const field of table.fields) this.addField(table, field)
        }
        this.storage.kv.put('schema', state)
      }
      else {
        const chunk = JSON.parse(payload) as StoreChunk
        const table = this.state().tables.find(t => t.id === chunk.table)!
        const keys = [...metadata, ...table.fields.map(f => fieldColumn(f.id))]
        for (const row of chunk.rows) this.write(physical(table), keys, keys.map(k => row[k]!))
      }
      this.storage.kv.put('next', next + 1)
      return next + 1
    })
  }
}
