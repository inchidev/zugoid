import { createReadStream } from 'node:fs'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'

// Retry only transient failures. Every retry carries the same batch ID and body.
async function submit(url, token, args, send) {
  const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'bulk_create_records', arguments: args } })
  const headers = { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }
  if (process.env.ZUGOID_SPACE_ID) headers['x-zugoid-space'] = process.env.ZUGOID_SPACE_ID
  for (let attempt = 0; ; attempt++) {
    let response, text
    try {
      response = await send(url.href, { method: 'POST', redirect: 'error', headers, body, signal: AbortSignal.timeout(90000) })
      text = await response.text()
    } catch (error) {
      if (attempt >= 6) throw error
      await delay(1000 * 2 ** attempt)
      continue
    }
    if (attempt < 6 && (response.status === 429 || response.status >= 500)) {
      const seconds = Number(response.headers.get('retry-after')) || 0
      await delay(1000 * Math.max(seconds, 2 ** attempt))
      continue
    }
    if (!response.ok) throw new Error('MCP returned HTTP ' + response.status)
    const rpc = JSON.parse(text.match(/^data: *(\{.*\})\s*$/m)?.[1] ?? text)
    if (rpc.error) throw new Error(rpc.error.message)
    const payload = JSON.parse(rpc.result.content[0].text)
    if (rpc.result.isError) throw new Error(payload.error?.message ?? 'Import rejected')
    if (payload.preview !== args.preview || payload.results?.length !== args.rows.length ||
      !payload.results.every(row => row.ok && (args.preview || row.recordId))) throw new Error('Incomplete batch response')
    return
  }
}

export async function importData([origin, databaseId, prefix, path, mode = '--preview', ...extra], token, send = fetch) {
  if (!token || !origin || !databaseId || !path || !/^[\w.-]{1,96}$/.test(prefix) || extra.length || !['--commit', '--preview'].includes(mode))
    throw new Error('Set ZUGOID_MCP_TOKEN and run node scripts/import-data.mjs SERVER_URL TABLE_ID IMPORT_ID FILE.ndjson [--commit]')
  const url = new URL('/mcp', origin)
  if (url.username || url.password || (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))))
    throw new Error('Use HTTPS or a local Server')
  const preview = mode === '--preview'
  // Stay under the MCP token limit and leave time for interactive work on a shared VPS.
  const interval = Number(process.env.ZUGOID_IMPORT_INTERVAL_MS ?? 125)
  if (!Number.isFinite(interval) || interval < 100 || interval > 60000) throw new Error('Set ZUGOID_IMPORT_INTERVAL_MS between 100 and 60000')
  let next = 0
  let rows = [], bytes = 0, batch = 0, line = 0, count = 0
  const flush = async () => {
    if (!rows.length) return
    const batchId = prefix + '-' + batch
    const remaining = next - performance.now()
    if (remaining > 0) await delay(remaining)
    next = performance.now() + interval
    try { await submit(url, token, { databaseId, batchId, rows, preview }, send) }
    catch (error) { throw new Error('Stopped at ' + batchId + ' after ' + count + ' records. ' + error.message, { cause: error }) }
    count += rows.length
    rows = []
    bytes = 0
    batch++
    if (batch % 100 === 0) console.log({ preview, batch, count })
  }
  const stream = createReadStream(path)
  try {
    for await (const raw of createInterface({ input: stream, crlfDelay: Infinity })) {
      line++
      if (!raw.trim()) continue
      const size = Buffer.byteLength(raw) + 64
      if (size > 1500000) throw new Error('Row too large on line ' + line)
      if (rows.length === 1000 || bytes + size > 1500000) await flush()
      let row
      try { row = JSON.parse(raw) } catch { throw new Error('Invalid JSON on line ' + line) }
      if (!row || typeof row !== 'object' || Array.isArray(row) || !Object.keys(row).length ||
        Object.keys(row).some(key => !['title', 'values'].includes(key))) throw new Error('Expected title or values on line ' + line)
      rows.push(row)
      bytes += size
    }
    await flush()
    return { preview, batch, count }
  } finally { stream.destroy() }
}

if (import.meta.main) {
  try { console.log(await importData(process.argv.slice(2), process.env.ZUGOID_MCP_TOKEN)) }
  catch (error) { console.error(error.message); process.exitCode = 1 }
}
