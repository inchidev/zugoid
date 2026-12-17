import { DurableObject } from 'cloudflare:workers'
import { z } from 'zod'
import { newId } from '../shared/ids'
import type { StoreCell, StoreChunk, StoreCommand, StoreFailure, StoreField, StorePage, StoreQuery, StoreSnapshot, StoreTable } from '../shared/data-store'

type Scalar = string | number | null
type Raw = Record<string, Scalar> & { id: string; title: string; version: number }
const error = (message: string, status = 400): StoreFailure => ({ error: message, status })
const missing = () => error('Table not found', 404)
const conflict = () => error('This row changed. Reload before editing again.', 409)
const duplicates = (items: { id: string; name: string }[], name: string, except?: string) =>
  items.some(item => item.id !== except && item.name.toLowerCase() === name.toLowerCase())

// Physical names are solely derived from generated IDs, including during recovery.
function identifier(id: string) {
  if (!z.uuid().safeParse(id).success) throw new Error('Invalid schema identifier')
  return '_' + id.replaceAll('-', '')
}
const physical = (table: StoreTable) => 't' + identifier(table.id)
const column = (field: StoreField) => 'f' + identifier(field.id)
function valid(field: StoreField, value: StoreCell) {
  if (value === null) return true
  switch (field.type) {
    case 'boolean': return typeof value === 'boolean'
    case 'number': return typeof value === 'number' && Number.isFinite(value)
    case 'text': return typeof value === 'string'
    case 'date': return z.iso.date().safeParse(value).success
    case 'relation': return z.uuid().safeParse(value).success
  }
}

/** All schema and row changes in one Database serialize in the same SQLite transaction. */
export class DataDurableObject extends DurableObject {
  private get sql() { return this.ctx.storage.sql }

  private state(): StoreSnapshot {
    const state = this.ctx.storage.kv.get<StoreSnapshot>('schema')
    if (!state) throw new Error('Database unavailable. Restore from a Server backup.')
    return state
  }

  private createTable(table: StoreTable) {
    const name = physical(table)
    this.sql.exec(`CREATE TABLE ${name}(id TEXT PRIMARY KEY, title TEXT NOT NULL COLLATE NOCASE, version INTEGER NOT NULL, request TEXT NOT NULL UNIQUE);
      CREATE INDEX ${name}_title ON ${name}(title,id)`)
  }

  private addField(table: StoreTable, field: StoreField) {
    const name = physical(table)
    const key = column(field)
    const type = field.type === 'number' ? 'REAL' : field.type === 'boolean' ? 'INTEGER' : 'TEXT COLLATE NOCASE'
    this.sql.exec(`ALTER TABLE ${name} ADD COLUMN ${key} ${type};
      CREATE INDEX ${name}${key} ON ${name}(${key},id)`)
  }

  initialize(name: string) {
    this.ctx.storage.transactionSync(() => {
      if (this.ctx.storage.kv.get('schema')) throw new Error('Database already exists')
      const table = { id: newId(), name, fields: [] }
      this.createTable(table)
      this.ctx.storage.kv.put('schema', { revision: 1, tables: [table] })
    })
  }

  change(command: StoreCommand) {
    return this.ctx.storage.transactionSync(() => {
      const state = this.state()
      const result = this.apply(state.tables, command)
      if (!('error' in result)) {
        state.revision++
        this.ctx.storage.kv.put('schema', state)
      }
      return result
    })
  }

  private apply(tables: StoreTable[], cmd: StoreCommand): StoreFailure | { id: string } {
    if (cmd.op === 'table') {
      if (tables.length >= 64) return error('A database supports up to 64 tables')
      if (duplicates(tables, cmd.name)) return error('Table name already used', 409)
      const table = { id: newId(), name: cmd.name, fields: [] }
      this.createTable(table)
      tables.push(table)
      return { id: table.id }
    }
    const table = tables.find(t => t.id === cmd.table)
    if (!table) return missing()
    const name = physical(table)
    if (cmd.op === 'rename') {
      const item = cmd.field ? table.fields.find(f => f.id === cmd.field) : table
      if (!item) return error('Field not found', 404)
      if ((cmd.field && cmd.name.toLowerCase() === 'name') || duplicates(cmd.field ? table.fields : tables, cmd.name, item.id)) return error('Name already used', 409)
      item.name = cmd.name
      return { id: item.id }
    }
    if (cmd.op === 'column') {
      if (table.fields.length >= 64) return error('A table supports up to 64 custom fields')
      if (cmd.name.toLowerCase() === 'name' || duplicates(table.fields, cmd.name)) return error('Field name already used', 409)
      if (cmd.type === 'relation' ? !tables.some(t => t.id === cmd.target) : cmd.target !== undefined) return error('Invalid relation target')
      const field = { id: newId(), name: cmd.name, type: cmd.type, target: cmd.target }
      this.addField(table, field)
      table.fields.push(field)
      return { id: field.id }
    }
    if (cmd.op === 'delete') {
      // Check incoming links here so even cyclic relations can be restored in bounded pages.
      for (const source of tables) for (const field of source.fields) {
        if (field.target === table.id && this.sql.exec(`SELECT 1 FROM ${physical(source)} WHERE ${column(field)}=? LIMIT 1`, cmd.id).toArray().length) {
          return error('Remove the links to this row before deleting it', 409)
        }
      }
      return this.sql.exec(`DELETE FROM ${name} WHERE id=? AND version=?`, cmd.id, cmd.version).rowsWritten ? { id: cmd.id } : conflict()
    }
    const keys: string[] = []
    const values: Scalar[] = []
    for (const [id, value] of Object.entries(cmd.values)) {
      const field = table.fields.find(f => f.id === id)
      if (!field || !valid(field, value)) return error('Invalid field or value')
      if (field.type === 'relation' && value !== null) {
        const target = tables.find(t => t.id === field.target)!
        if (!this.sql.exec(`SELECT 1 FROM ${physical(target)} WHERE id=?`, String(value)).toArray().length) return error('Linked row no longer exists', 409)
      }
      keys.push(column(field))
      values.push(typeof value === 'boolean' ? Number(value) : value)
    }
    if (cmd.op === 'insert') {
      const [prior] = this.sql.exec<{ id: string }>(`SELECT id FROM ${name} WHERE request=?`, cmd.request).toArray()
      if (prior) return { id: prior.id }
      const id = newId()
      const cols = ['id', 'title', 'version', 'request', ...keys]
      this.sql.exec(`INSERT INTO ${name}(${cols}) VALUES (${cols.map(() => '?')})`, id, cmd.title, 1, cmd.request, ...values)
      return { id }
    }
    const set = ['version=version+1', 'title=?', ...keys.map(key => key + '=?')]
    return this.sql.exec(`UPDATE ${name} SET ${set} WHERE id=? AND version=?`, cmd.title, ...values, cmd.id, cmd.version).rowsWritten ? { id: cmd.id } : conflict()
  }

  read(query: StoreQuery): StorePage | StoreFailure {
    const { tables } = this.state()
    const table = query.table ? tables.find(t => t.id === query.table) : tables[0]
    if (!table) return missing()
    const name = physical(table)
    const field = table.fields.find(f => f.id === query.sort)
    if (!field && !['title', 'id'].includes(query.sort)) return error('Unknown sort field')
    const sort = query.prefix ? 'title' : field ? column(field) : query.sort === 'title' ? 'title' : 'id'
    const dir = query.direction === 'asc' ? 'ASC' : 'DESC'
    const cmp = dir === 'ASC' ? '>' : '<'
    const rows: Raw[] = []
    const select = (where: string, ...args: Scalar[]) => {
      if (rows.length > query.limit) return
      if (query.prefix) {
        where += " AND title LIKE ? ESCAPE '!'"
        args.push(query.prefix.replace(/[!%_]/g, '!$&') + '%')
      }
      const order = sort === 'id' ? 'id ' + dir : `${sort} ${dir},id ${dir}`
      rows.push(...this.sql.exec<Raw>(`SELECT * FROM ${name} WHERE ${where} ORDER BY ${order} LIMIT ?`, ...args, query.limit + 1 - rows.length).toArray())
    }
    if (!query.after) select('1')
    else if (sort === 'id') select(`id${cmp}?`, query.after)
    else {
      const [cursor] = this.sql.exec(`SELECT ${sort} AS v FROM ${name} WHERE id=?`, query.after).toArray()
      if (!cursor) return error('This page changed. Return to the first page.', 409)
      const v = cursor.v as Scalar
      // Seek through ties separately. SQLite places NULL first in ascending order.
      select(`${sort} IS ? AND id${cmp}?`, v, query.after)
      if (v !== null) select(`${sort}${cmp}?`, v)
      if (v === null && dir === 'ASC') select(`${sort} IS NOT NULL`)
      if (v !== null && dir === 'DESC') select(`${sort} IS NULL`)
    }
    const next = rows.length > query.limit ? rows[query.limit - 1]!.id : null
    if (next) rows.pop()
    const labels: Record<string, string> = {}
    for (const f of table.fields.filter(f => f.target)) {
      const target = tables.find(t => t.id === f.target)!
      const ids = rows.map(row => row[column(f)]).filter((v): v is string => typeof v === 'string')
      if (ids.length) for (const link of this.sql.exec<{ id: string; title: string }>(`SELECT id,title FROM ${physical(target)} WHERE id IN (${ids.map(() => '?')})`, ...ids)) labels[link.id] = link.title
    }
    return { tables, table: table.id, next, labels, rows: rows.map(row => ({
      id: row.id, title: row.title, version: row.version,
      values: Object.fromEntries(table.fields.map(f => {
        const value = row[column(f)] ?? null
        return [f.id, value !== null && f.type === 'boolean' ? Boolean(value) : value]
      })),
    })) }
  }

  async purge() { await this.ctx.storage.deleteAll() }

  snapshot() { return this.state() }

  chunk(revision: number, id: string, after: string): StoreChunk {
    const state = this.state()
    const table = state.tables.find(t => t.id === id)
    if (!table || revision !== state.revision) throw new Error('Data changed during backup. Retry while idle.')
    const rows = []
    let bytes = 0
    for (const row of this.sql.exec<Raw>(`SELECT * FROM ${physical(table)} WHERE id > ? ORDER BY id LIMIT 500`, after)) {
      rows.push(row)
      bytes += JSON.stringify(row).length
      if (bytes >= 32000) break
    }
    return { table: id, rows }
  }

  // A restored catalog always names a fresh object. Progress and rows commit together.
  restore(part: number, payload: string) {
    return this.ctx.storage.transactionSync(() => {
      const next = this.ctx.storage.kv.get<number>('next') ?? 0
      if (next !== part) return next
      if (part === 0) {
        if (this.ctx.storage.kv.get('schema')) throw new Error('Recovery target already in use')
        const state = JSON.parse(payload) as StoreSnapshot
        for (const table of state.tables) {
          this.createTable(table)
          for (const field of table.fields) this.addField(table, field)
        }
        this.ctx.storage.kv.put('schema', state)
      }
      else {
        const chunk = JSON.parse(payload) as StoreChunk
        const table = this.state().tables.find(t => t.id === chunk.table)!
        const keys = ['id', 'title', 'version', 'request', ...table.fields.map(column)]
        const sql = `INSERT INTO ${physical(table)}(${keys}) VALUES(${keys.map(() => '?')})`
        for (const row of chunk.rows) this.sql.exec(sql, ...keys.map(k => row[k]!))
      }
      this.ctx.storage.kv.put('next', next + 1)
      return next + 1
    })
  }
}
