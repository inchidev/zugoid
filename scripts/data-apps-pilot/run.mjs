// Exercise a local Server build and an additive test-only SQL class on clean disks.
import assert from 'node:assert/strict'
import { randomUUID, createHash } from 'node:crypto'
import { open, appendFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { host } from './host.mjs'

const { values } = parseArgs({ options: {
  linux: { type: 'boolean' },
  split: { type: 'boolean' },
  batch: { type: 'string', default: '250' },
  rows: { type: 'string', default: '10000' },
  pause: { type: 'string', default: '0' },
} })
const pause = Number(values.pause)
assert.ok(Number.isSafeInteger(pause) && pause >= 0 && pause <= 1000)
const rows = Number(values.rows)
const batch = Number(values.batch)
assert.ok(Number.isSafeInteger(batch) && batch > 0 && batch <= 5000)
assert.ok(Number.isSafeInteger(rows) && rows >= 10000 && rows <= 1000000)
const hash = input => createHash('sha256').update(JSON.stringify(input)).digest('hex')
const v1 = { name: 'Orders', fields: ['customer'] }
const v2 = { name: 'Orders', fields: ['customer', 'delivery'] }

async function exercise(core, data = core) {
  const { origin, token } = core
  const { admin, editor, reader } = data
  let cookie = ''
  async function api(path, body) {
    const response = await fetch(origin + path, {
      method: body ? 'POST' : 'GET', headers: { cookie, origin, 'Content-Type': 'application/json' },
      body: JSON.stringify(body), signal: AbortSignal.timeout(30000),
    })
    assert.equal(response.status, 200, path + ': ' + (response.ok ? '' : await response.text()))
    for (const c of response.headers.getSetCookie()) if (c.includes('session_token=')) cookie = c.split(';')[0]
    return response.json()
  }
  async function call(db, op, body = {}, credential, status = 200) {
    const target = db === 'restored' ? core : data
    const auth = credential ?? target.admin
    const response = await fetch(target.origin + '/__pilot/' + db + '/' + op, {
      method: 'POST', headers: { authorization: 'Bearer ' + auth }, body: JSON.stringify(body),
      signal: AbortSignal.timeout(30000),
    })
    assert.equal(response.status, status, op + ' on ' + db)
    if (status === 200) return response.json()
  }
  const activate = (db, epoch, app) => call(db, 'activate', { epoch, app, digest: hash(app) })
  const live = (op, args) => call('live', op, args)
  await api('/api/setup/owner', { token, username: 'owner', name: 'Test owner', password: randomUUID() })
  const { server } = await api('/api/server')
  const { channels } = await api('/api/servers/' + server.id + '/channels')
  const channel = channels.find(c => c.name === 'general')
  const messages = '/api/channels/' + channel.id + '/messages'
  const sent = await api(messages, { content: 'Message before import' })
  async function chat() {
    const page = await api(messages)
    assert.ok(page.messages.some(m => m.id === sent.message.id))
  }
  await chat()
  await call('live', 'activate', { epoch: 0, app: v1, digest: hash(v2) }, admin, 400)
  await call('live', 'read', {}, '', 403)
  await call('live', 'activate', { epoch: 0, app: v1, digest: hash(v1) }, editor, 403)
  await call('live', 'edit', {}, reader, 403)
  await call('preview', 'read', {}, reader, 403)
  await call('live', 'seed', { start: 1, count: 1 }, reader, 403)
  assert.equal((await activate('live', 0, v1)).epoch, 1)
  await activate('preview', 0, v2)
  await call('preview', 'seed', { start: 1, count: 1 })
  assert.equal((await call('preview', 'read')).rows[0].delivery, null)
  assert.deepEqual((await call('live', 'read', {}, reader)).rows, [])
  console.log('PASS: clean Server, authenticated Chat, manifest digest, role and Preview isolation')

  async function measure(fn, n) {
    const times = []
    for (let i = 0; i < n; i++) {
      const start = performance.now()
      await fn()
      times.push(performance.now() - start)
    }
    return times
  }
  function stats(times) {
    times.sort((a, b) => a - b)
    const percentile = p => Number(times[Math.ceil(p * times.length) - 1].toFixed(2))
    return { samples: times.length, p50: percentile(.5), p95: percentile(.95), p99: percentile(.99) }
  }
  const baseline = await measure(chat, 50)
  const latency = []
  let importing = true
  const started = performance.now()
  const load = async () => {
    try {
      for (let start = 1; start <= rows; start += batch) {
        if (pause && start > 1) await delay(pause)
        await live('seed', { start, count: Math.min(batch, rows - start + 1) })
      }
    } finally { importing = false }
  }
  await Promise.all([load(), (async () => {
    while (importing) latency.push(...await measure(chat, 1))
  })()])
  const elapsed = Math.round(performance.now() - started)
  let cursor = { price: -1, id: 0 }
  const seen = new Set()
  let maxRowsRead = 0, bytes
  const timings = await measure(async () => {
    const page = await live('page', cursor)
    assert.equal(page.rows.length, 50)
    maxRowsRead = Math.max(maxRowsRead, page.read)
    bytes = page.bytes
    for (const row of page.rows) {
      assert.equal(row.id % 20, 3)
      assert.ok(!seen.has(row.id))
      assert.ok(row.price > cursor.price || (row.price === cursor.price && row.id > cursor.id))
      seen.add(row.id)
      cursor = row
    }
  }, Math.min(100, Math.floor(rows / 1000)))
  console.log(JSON.stringify({ linux: !!values.linux, split: !!values.split, rows, batch, pause, bytes, insertMs: elapsed, chatMs: stats(baseline), duringMs: stats(latency),
    pageMs: stats(timings), maxRowsRead }))
  assert.ok(maxRowsRead <= 100, 'Index must seek to each page')
  const edit = { epoch: 1, revision: 0, key: randomUUID(), price: 123 }
  const results = await Promise.all([call('live', 'edit', edit, editor), call('live', 'edit', { ...edit, key: randomUUID() }, editor)])
  assert.deepEqual(results.map(r => r.error ?? 'ok').sort(), ['conflict', 'ok'])
  assert.equal((await activate('live', 1, v2)).epoch, 2)
  assert.equal((await activate('live', 1, v1)).error, 'stale_release')
  assert.equal((await live('edit', edit)).error, 'stale_release')
  const receipt = { epoch: 2, revision: 1, key: randomUUID(), price: 456, delivery: '2027-01-02' }
  assert.deepEqual(await live('edit', receipt), { revision: 2 })
  assert.deepEqual(await live('edit', receipt), { revision: 2 })
  assert.equal((await live('edit', { ...receipt, price: 1 })).error, 'key_reused')
  await activate('live', 2, v1)
  assert.ok(!('delivery' in (await live('read')).rows[0]))
  assert.equal((await live('edit', { ...receipt, epoch: 3 })).error, 'field_denied')
  assert.deepEqual(await live('edit', { ...edit, epoch: 3, revision: 2, key: randomUUID() }), { revision: 3 })
  await data.restart()
  if (core !== data) await core.restart()
  await chat()
  assert.equal((await live('read')).epoch, 3)
  await activate('live', 3, v2)
  assert.equal((await live('read')).rows[0].delivery, receipt.delivery)
  assert.equal((await call('preview', 'read')).rows[0].revision, 0)
  console.log('PASS: concurrent edits, replay, release fencing, compatible rollback, restart, Chat and persistent fields')

  // Persist one final command so a retry after restore must find its original receipt.
  const retry = { ...receipt, epoch: 4, revision: 3, key: randomUUID() }
  assert.deepEqual(await live('edit', retry), { revision: 4 })
  const archive = resolve(data.dir, 'snapshot.jsonl')
  const exported = performance.now()
  // No writes during this export. Bound memory by keeping one page at a time.
  const expected = { orders: 1, lines: rows + 4, receipts: 4, installation: 1 }
  for (const table of Object.keys(expected)) {
    let after = table === 'receipts' ? '' : 0
    let count = 0
    for (;;) {
      const page = await live('dump', { table, after })
      if (!page.length) break
      await appendFile(archive, JSON.stringify({ table, after, rows: page, digest: hash(page) }) + '\n', { mode: 0o600 })
      after = page.at(-1)[0]
      count += page.length
    }
    assert.equal(count, expected[table])
  }
  const restoring = performance.now()
  const restored = { orders: 0, lines: 0, receipts: 0, installation: 0 }
  const file = await open(archive)
  try {
    for await (const line of file.readLines()) {
      const { table, after, rows, digest } = JSON.parse(line)
      assert.equal(hash(rows), digest)
      restored[table] += rows.length
      await call('restored', 'restore', { table, rows })
      assert.equal(hash(await call('restored', 'dump', { table, after })), digest)
    }
  } finally { await file.close() }
  assert.deepEqual(restored, expected)
  assert.deepEqual(await call('restored', 'edit', retry), { revision: 4 })
  assert.deepEqual(await call('restored', 'read'), await live('read'))
  console.log(JSON.stringify({ exportMs: Math.round(restoring - exported), restoreAndVerifyMs: Math.round(performance.now() - restoring) }))
  console.log('PASS: snapshot restored into a fresh object, four tables verified, retry returned original receipt')
}

await host(values.linux, core => values.split
  ? host(values.linux, data => exercise(core, data))
  : exercise(core))
