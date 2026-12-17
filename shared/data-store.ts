import { z } from 'zod'

const label = z.string().trim().min(1).max(80)
const title = z.string().trim().min(1).max(500)
const id = z.uuid()
export const storeCreate = z.strictObject({ name: label, table: label })
export const columnTypes = ['text', 'number', 'date', 'boolean', 'relation'] as const
export const storeSchemaChange = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('table'), name: label }),
  z.strictObject({ op: z.literal('column'), table: id, name: label, type: z.enum(columnTypes), target: id.optional() }),
  z.strictObject({ op: z.literal('rename'), table: id, field: id.optional(), name: label }),
])
const cell = z.union([z.string().max(4096), z.number(), z.boolean(), z.null()])
const values = z.record(id, cell)
export const storeWrite = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('insert'), table: id, request: id, title, values }),
  z.strictObject({ op: z.literal('update'), table: id, id, version: z.int().positive(), title, values }),
  z.strictObject({ op: z.literal('delete'), table: id, id, version: z.int().positive() }),
])
export const storeQuery = z.strictObject({
  table: id.optional(),
  sort: z.union([z.literal('id'), z.literal('title'), id]).default('id'),
  direction: z.enum(['asc', 'desc']).default('desc'),
  prefix: z.string().trim().max(500).default(''),
  after: id.optional(),
  limit: z.coerce.number().int().min(1).max(50).default(50),
})
export type StoreQuery = z.output<typeof storeQuery>
export type StoreCommand = z.output<typeof storeSchemaChange> | z.output<typeof storeWrite>
export type StoreField = { id: string; name: string; type: typeof columnTypes[number]; target?: string }
export type StoreTable = { id: string; name: string; fields: StoreField[] }
export type StoreCell = z.output<typeof cell>
export type StoreRow = { id: string; title: string; version: number; values: Record<string, StoreCell> }
export type StorePage = { tables: StoreTable[]; table: string; rows: StoreRow[]; next: string | null; labels: Record<string, string> }
export type StoreSummary = { id: string; name: string }
export type StoreSnapshot = { revision: number; tables: StoreTable[] }
export type StoreChunk = { table: string; rows: Record<string, string | number | null>[] }
export type StoreFailure = { error: string; status: number }

export interface StoreRpc {
  initialize(name: string): Promise<void>
  read(input: StoreQuery): Promise<StorePage | StoreFailure>
  change(command: StoreCommand): Promise<{ id: string } | StoreFailure>
  snapshot(): Promise<StoreSnapshot>
  chunk(revision: number, table: string, after: string): Promise<StoreChunk>
  restore(part: number, payload: string): Promise<number>
}
