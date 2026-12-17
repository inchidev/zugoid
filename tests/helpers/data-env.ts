import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { DataSqlite } from '../../workers/data-sqlite'
import { d1 } from './sqlite-d1'

// Run the same SQL and sequence logic as workerd. Each named store owns a separate SQLite file.
const stores = new WeakMap<DatabaseSync, Map<string, DataSqlite>>()
export function dataEnv(database: DatabaseSync, storage?: DatabaseSync) {
  const objects = stores.get(database) ?? new Map<string, DataSqlite>()
  stores.set(database, objects)
  const DATA_DO = {
    getByName(key: string) {
      if (!objects.has(key)) {
        const sqlite = storage ?? new DatabaseSync(':memory:')
        let kv = new Map()
        objects.set(key, new DataSqlite({
          kv: { get: (key: string) => structuredClone(kv.get(key)), put: (key: string, value: unknown) => kv.set(key, structuredClone(value)) },
          sql: {
            exec(sql: string, ...args: SQLInputValue[]) {
              if (!args.length && sql.includes(';')) { sqlite.exec(sql); return }
              const rows = sqlite.prepare(sql).all(...args)
              return Object.assign(rows, { toArray: () => rows })
            },
          },
          transactionSync(fn: () => unknown) {
            const previous = structuredClone(kv)
            sqlite.exec('BEGIN')
            try { const value = fn(); sqlite.exec('COMMIT'); return value }
            catch (error) { kv = previous; sqlite.exec('ROLLBACK'); throw error }
          },
        } as unknown as DurableObjectStorage))
      }
      return objects.get(key)!
    },
  }
  return { DB: d1(database), DATA_DO: DATA_DO as unknown as DurableObjectNamespace }
}
