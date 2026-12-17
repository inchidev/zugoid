import type { DatabaseFieldType } from './database'

export type Scalar = string | number | null
export type StoreField = { id: string; type: DatabaseFieldType }
export type StoreTable = { id: string; fields: StoreField[]; seq: number; cursor: string | null }
export type StoreSnapshot = { revision: number; tables: StoreTable[] }
export type StoreRow = Record<string, Scalar>
export type StoreChunk = { table: string; rows: StoreRow[] }
export type StoreChange = { seq: number; id: string; row: StoreRow | null; values: StoreRow }
export type StoreQuery = { sql: string; values: Scalar[] }

// Imported identifiers can predate UUIDs. Never interpolate names or untrusted ids into SQL.
export function storageId(id: string) {
  if (!id || id.length > 200) throw new Error('Invalid Data identifier')
  return Array.from(new TextEncoder().encode(id), byte => byte.toString(16).padStart(2, '0')).join('')
}
export const fieldColumn = (id: string) => 'f_' + storageId(id)

export interface StoreRpc {
  sync(id: string, fields: StoreField[], changes: StoreChange[], seed?: string): Promise<string | null>
  query(id: string, queries: StoreQuery[]): Promise<{ results: StoreRow[] }[]>
  drop(id: string, fieldId?: string): Promise<void>
  snapshot(): Promise<StoreSnapshot>
  chunk(revision: number, table: string, after: string): Promise<StoreChunk>
  restore(part: number, payload: string): Promise<number>
}
