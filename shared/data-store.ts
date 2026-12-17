import type { DatabaseFieldType } from './database'

export type Scalar = string | number | null
export type StoreField = { id: string; type: DatabaseFieldType }
export type StoreTable = { id: string; fields: StoreField[]; seq: number; count: number; cursor: string | null }
export type StoreSnapshot = { revision: number; tables: StoreTable[] }
export type StoreRow = Record<string, Scalar>
export type StoreChunk = { table: string; rows: Scalar[][] }
export type StoreChange = { seq: number; id: string; row: StoreRow | null; values: StoreRow; relations?: Record<string, string[]> }
export type StoreQuery = { addRowCount?: boolean; sql: string; values: Scalar[] }

// Imported identifiers can predate UUIDs. Never interpolate names or untrusted ids into SQL.
export function storageId(id: string) {
  if (!id || id.length > 200) throw new Error('Invalid Data identifier')
  return Array.from(new TextEncoder().encode(id), byte => byte.toString(16).padStart(2, '0')).join('')
}
export const fieldColumn = (id: string) => 'f_' + storageId(id)

export interface StoreRpc {
  append(id: string, batch: RowBatch): Promise<RowReceipt>
  edit(id: string, patch: RowUpdate): Promise<StoreRow | null>
  transition(id: string, row: string, version: number, action: 'attach' | 'trash' | 'restore' | 'purge', now: string): Promise<boolean>
  counts(): Promise<Record<string, number>>
  sync(id: string, fields: StoreField[], changes: StoreChange[], seed?: string): Promise<string | null>
  query(id: string, queries: StoreQuery[]): Promise<{ results: StoreRow[] }[]>
  drop(id: string, fieldId?: string): Promise<void>
  snapshot(): Promise<StoreSnapshot>
  chunk(revision: number, table: string, after: string): Promise<StoreChunk>
  revision(): Promise<number>
  progress(storeId: string, key: string): Promise<number>
  fence(revision: number, storeId: string, key: string): Promise<boolean>
  restore(first: number, payloads: string[], storeId: string, key: string): Promise<number>
}

/** Row addresses carry their routing key. They never convey authority. */
export function rowTable(id: string) {
  return /^r~([a-zA-Z0-9_-]{1,80})~[a-f0-9]{32}-[0-9]{1,4}$/u.exec(id)?.[1] ?? null
}
export type RowValues = { title: string; values: StoreRow; relations: Record<string, string[]> }
export type RowBatch = {
  actor: string; now: string; key?: string; digest?: string; rows: RowValues[]
}
export type RowUpdate = {
  id: string; version: number; now: string; actor: string
  title?: string; position?: number; values: StoreRow; relations: Record<string, string[]>
}
export type RowReceipt = { ids: string[]; replay: boolean } | { conflict: true }
