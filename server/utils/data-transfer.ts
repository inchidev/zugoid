import { nowIso } from '../../shared/ids'
import { sha256Hex } from '../../shared/server-settings'
import type { RowValues } from '../../shared/data-store'
import { openTable } from './data-store'
import { z } from 'zod'
import { authorize, authorizeResource, ServerAction, type AuthorizationContext } from '../../shared/authorization'
import { csvCell } from '../../shared/data-csv'
import { dataError } from '../../shared/data-errors'
import type { ZugoidEnv } from '../../workers/env'
import { createRecordSchema, recordDigest, rowValues } from './record-service'
import { databaseFieldsFor, prepareRecordBatch, prepareRecordValues, requireDatabase } from './database-data'
import { loadDatabasePage } from './database-views'
import { fail } from './cf'

export const bulkRecordsSchema = z.object({
  databaseId: z.string().min(1),
  batchId: z.string().min(1).max(120).optional(),
  rows: z.array(z.record(z.string(), z.unknown())).min(1).max(1000),
  preview: z.boolean().default(true),
})

/** A batch ID selects atomic writes. Per-row IDs select independent results. */
export async function bulkCreateRecords(env: ZugoidEnv, auth: AuthorizationContext, input: z.input<typeof bulkRecordsSchema>) {
  authorize(auth, ServerAction.writeRecords)
  const body = bulkRecordsSchema.parse(input)
  authorizeResource(auth, 'databases', body.databaseId)
  await requireDatabase(env, body.databaseId, true, auth)
  const fields = new Map((await databaseFieldsFor(env, body.databaseId)).map(field => [field.id, field]))
  if (body.batchId) {
    // A large import commits one bounded chunk or nothing. No per-row D1 writes,
    // notifications, audit entries, receipt lookups or cross-object calls.
    const parsed = body.rows.map(raw => createRecordSchema.parse(raw))
    if (parsed.some(row => row.requestId)) fail(400, 'mixed_receipts', 'Use a batch ID or individual request IDs')
    const validated = await prepareRecordBatch(env, fields, parsed.map(row => row.values),
      () => fail(400, 'unknown_field', 'Unknown field'), id => authorizeResource(auth, 'databases', id), auth)
    const rows: RowValues[] = validated.map((prepared, index) => ({
      title: parsed[index]!.title,
      ...rowValues(prepared),
    }))
    let ids: string[] = []
    const payload = JSON.stringify(rows)
    if (new TextEncoder().encode(payload).length > 2_000_000) fail(413, 'batch_too_large', 'Send a smaller batch')
    if (!body.preview) {
      const digest = await sha256Hex(payload)
      const db = await openTable(env, body.databaseId, [...fields.values()])
      const result = await db.append(body.databaseId, { actor: auth.principal.id, now: nowIso(), key: 'batch:' + body.batchId, digest, rows })
      if ('conflict' in result) fail(409, 'request_conflict', 'Batch ID already used for different rows')
      ids = result.ids
    }
    return { preview: body.preview, results: rows.map((_, index) => ({ index, requestId: null, ok: true, recordId: ids[index] ?? null })) }
  }
  if (body.rows.length > 50) fail(400, 'batch_required', 'Supply a batchId for more than 50 rows')
  const results = []
  const db = body.preview ? null : await openTable(env, body.databaseId, [...fields.values()])
  const schema = createRecordSchema.safeExtend({ requestId: z.string().min(1).max(120) })
  for (const [index, inputRow] of body.rows.entries()) {
    const requestId = typeof inputRow.requestId === 'string' ? inputRow.requestId : null
    try {
      const row = schema.parse(inputRow)
      const prepared = await prepareRecordValues(env, fields, row.values, () => fail(400, 'unknown_field', 'A supplied field does not belong to this Database'), id => authorizeResource(auth, 'databases', id), auth)
      const receipt = db && await db.append(body.databaseId, {
        key: 'row:' + row.requestId, digest: await recordDigest(row), actor: auth.principal.id,
        now: nowIso(), rows: [{ title: row.title, ...rowValues(prepared) }],
      })
      if (receipt && 'conflict' in receipt) fail(409, 'request_conflict', 'This request ID was already used for different values')
      results.push({ index, requestId: row.requestId, ok: true as const, recordId: receipt?.ids[0] ?? null })
    }
    catch (error) { results.push({ index, requestId, ok: false as const, error: dataError(error) }) }
  }
  return { preview: body.preview, results }
}

export async function exportDatabaseCsv(env: ZugoidEnv, auth: AuthorizationContext, databaseId: string, options: { viewId?: string; search?: string; spreadsheetSafe?: boolean; dateFrom?: string; dateTo?: string }) {
  authorize(auth, ServerAction.readRecords)
  authorizeResource(auth, 'databases', databaseId)
  const first = await loadDatabasePage(env, databaseId, { viewId: options.viewId, search: options.search ?? '', page: 1, pageSize: 100, authorization: auth, dateFrom: options.dateFrom, dateTo: options.dateTo })
  if (first.total > 10_000) fail(413, 'export_too_large', 'Filter the view to at most 10,000 records before exporting')
  const visible = first.view.config.visibleFieldIds
  const fields = visible === null ? first.database.fields : visible.flatMap(id => first.database.fields.filter(field => field.id === id))
  const rows = [['Title', ...fields.map(field => field.name)].map(value => csvCell(value, options.spreadsheetSafe)).join(',')]
  let bytes = new TextEncoder().encode(rows[0]!).byteLength + 2
  const append = (items: typeof first.items) => {
    for (const item of items) {
      const line = [item.title, ...fields.map(field => item.values[field.id] ?? null)].map(value => csvCell(value, options.spreadsheetSafe)).join(',')
      bytes += new TextEncoder().encode(line).byteLength + 2
      if (bytes > 10 * 1024 * 1024) fail(413, 'export_too_large', 'Filter the view to produce a CSV smaller than 10 MB')
      rows.push(line)
    }
  }
  append(first.items)
  for (let page = 2; (page - 1) * 100 < first.total; page++) {
    const next = await loadDatabasePage(env, databaseId, { viewId: first.view.id, search: options.search ?? '', page, pageSize: 100, authorization: auth, dateFrom: options.dateFrom, dateTo: options.dateTo })
    append(next.items)
  }
  return rows.join('\r\n') + '\r\n'
}
