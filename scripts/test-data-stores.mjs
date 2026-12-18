import { archiveBatch, archiveDatabases } from '../shared/data-archive.ts'
import assert from 'node:assert/strict'

import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { importData } from './import-data.mjs'

export async function testDataStores({ api, ids, db, runtime, origin }) {
  const catalog = '/api/servers/' + ids.alpha
  const create = async (body, expected = 200) => (await api('alpha', catalog + '/databases', { method: 'POST', body, expected })).payload.database
  const customers = await create({ name: 'Customers' })
  const id = customers.storeId
  assert.equal(id, customers.id)
  const orders = await create({
    name: 'Orders', storeId: id,
    fields: [
      ...Array.from({ length: 20 }, (_, n) => ({ name: 'Metric ' + n, type: 'number' })),
      { name: 'Customer', type: 'relation', relation: { databaseId: customers.id } },
    ],
  })
  assert.equal(orders.storeId, id)
  const insert = async (table, body) => (await api('alpha', '/api/databases/' + table + '/items', { method: 'POST', body })).payload.item
  const get = async (table, params = {}) => (await api('alpha', '/api/databases/' + table + '?' + new URLSearchParams(params))).payload
  const firstCustomer = await insert(customers.id, { title: 'Alpine' })
  const price = orders.fields[19].id
  const client = orders.fields[20].id
  const order = { requestId: crypto.randomUUID(), title: 'Order', values: { [price]: 4.5, [client]: [firstCustomer.id] } }
  const line = await insert(orders.id, order)
  assert.equal((await insert(orders.id, order)).id, line.id)
  const edit = { version: 1, title: 'Order A', values: { [price]: 12 } }
  const path = '/api/items/' + line.id + '/properties'
  await api('alpha', path, { method: 'PATCH', body: edit })
  await api('alpha', path, { method: 'PATCH', body: edit, expected: 409 })
  const page = await get(orders.id)
  assert.equal(page.linked[firstCustomer.id].title, 'Alpine')
  assert.equal(page.items[0].values[price], 12)
  assert.equal(page.items[0].version, 2)
  assert.equal((await get(customers.id)).items[0].title, 'Alpine')
  for (const amount of [null, 3, 12, 17]) await insert(orders.id, { title: 'Other', values: { [price]: amount } })
  const sorted = await get(orders.id, { sorts: JSON.stringify([{ fieldId: price, direction: 'asc' }]) })
  assert.deepEqual(sorted.items.map(row => row.values[price]), [3, 12, 12, 17, null])
  await api('beta', '/api/databases/' + orders.id, { expected: 404 })
  const list = (await api('alpha', catalog + '/data-resources')).payload.databases
  assert.equal(list.filter(table => table.storeId === id).length, 2)
  assert.equal(list.find(table => table.id === orders.id).itemCount, 5)
  await create({ name: 'Missing', storeId: crypto.randomUUID() }, 404)
  assert.equal(await db.prepare('SELECT 1 FROM data_store_changes WHERE table_id=?').bind(orders.id).first(), null)
  const models = await create({ name: 'Models' })
  const rows = Array.from({ length: 1000 }, (_, i) => ({ title: 'Model ' + i }))
  const batch = { rows, preview: false, batchId: 'models-1' }
  const upload = async (body, expected = 200) => (await api('alpha', '/api/databases/' + models.id + '/import', { method: 'POST', body, expected })).payload
  const receipt = await upload(batch)
  assert.equal(receipt.results.length, 1000)
  assert.deepEqual(await upload(batch), receipt)
  await upload({ ...batch, rows: [{ title: 'Different' }] }, 409)
  assert.equal((await get(models.id)).total, 1000)
  const card = receipt.results[0].recordId
  const cardPath = '/api/items/' + card
  assert.equal((await api('alpha', cardPath)).payload.item.title, 'Model 0')
  await api('beta', cardPath, { expected: 404 })
  await api('alpha', cardPath, { method: 'DELETE' })
  assert.equal((await get(models.id)).total, 999)
  await api('alpha', '/api/data-trash', { method: 'POST', body: { type: 'item', id: card, action: 'restore' } })
  assert.equal((await get(models.id)).total, 1000)
  assert.equal(await db.prepare('SELECT 1 FROM data_items WHERE database_id=?').bind(models.id).first(), null)
  assert.equal(await db.prepare('SELECT 1 FROM data_store_changes WHERE table_id=?').bind(models.id).first(), null)
  const subjectId = (await db.prepare('SELECT owner_id FROM server').first()).owner_id
  const { token } = (await api('alpha', catalog + '/mcp-tokens', { method: 'POST',
    body: { name: 'Catalog import', subjectId, scopes: ['data:write'] } })).payload.token
  const folder = await mkdtemp(join(tmpdir(), 'zugoid-import-'))
  try {
    const path = join(folder, 'models.ndjson')
    await writeFile(path, [...rows, { title: 'Final' }].map(row => JSON.stringify(row)).join('\n'))
    const send = (url, options) => runtime.dispatchFetch(url, { ...options, headers: { ...options.headers, Host: new URL(url).host } })
    const run = (...args) => importData([origin, models.id, 'mcp-models', path, ...args], token, send)
    assert.deepEqual(await run(), { count: 1001, batch: 2, preview: true })
    assert.equal((await get(models.id)).total, 1000)
    assert.deepEqual(await run('--commit'), { count: 1001, batch: 2, preview: false })
    await run('--commit')
    assert.equal((await get(models.id)).total, 2001)
    assert.equal(await db.prepare('SELECT 1 FROM data_items WHERE database_id=?').bind(models.id).first(), null)
    console.log('PASS: HTTP and streaming MCP catalog import, replay, conflict, Space access, Trash and no D1 pages')
  } finally { await rm(folder, { recursive: true, force: true }) }
  const before = await get(orders.id)
  return async (restored, archive) => {
    const databases = await archiveDatabases(archive)
    const shop = databases.find(entry => entry.storeId === id)
    const library = databases.find(entry => entry.storeId === models.id)
    await assert.rejects(archiveDatabases(archive.slice(0, archive.size - 512)))
    assert.deepEqual(shop.tables, ['Customers', 'Orders'])
    assert.ok(library.offsets.length >= 5)
    assert.equal(restored.prepare("SELECT 1 FROM sqlite_schema WHERE name='data_restore_pages'").get(), undefined)
    const endpoint = catalog + '/restore-data'
    const send = async (entry, action, fields = {}, expected = 200, actor = 'alpha-owner') =>
      (await api('alpha', endpoint, { method: 'POST', expected, actor, body: { action, archive: entry.archive, ticket: entry.ticket, ...fields } })).payload
    const finish = async (entry, state) => {
      const { target, live: replace } = state
      let first = state.next
      while (first < entry.offsets.length - 1) {
        const parts = await archiveBatch(archive, entry, first)
        const reply = await send(entry, 'upload', { first, target, parts, replace })
        assert.equal(reply.next, first + parts.length)
        first = reply.next
      }
      assert.equal((await send(entry, 'activate', { target, replace })).done, true)
      assert.equal((await send(entry, 'activate', { target, replace })).done, true)
    }
    await send(shop, 'inspect', {}, 403, 'alpha-member')
    await send(shop, 'inspect', { ticket: library.ticket }, 400)
    const key = restored.prepare('SELECT storage_key FROM data_stores WHERE id=?').get(id).storage_key
    assert.equal(key, 'restore:' + shop.archive)
    await db.prepare('UPDATE data_stores SET storage_key=? WHERE id=?').bind(key, id).run()
    const state = await send(shop, 'inspect')
    assert.equal(state.live, false)
    await create({ name: 'Blocked during recovery', storeId: id }, 409)
    const [schema] = await archiveBatch(archive, shop, 0)
    const first = { first: 0, target: state.target, parts: [schema] }
    await send(shop, 'upload', { ...first, parts: [{ ...schema, payload: schema.payload + ' ' }] }, 400)
    await send(shop, 'upload', { ...first, first: 1 }, 400)
    assert.equal((await send(shop, 'upload', first)).next, 1)
    assert.equal((await send(shop, 'upload', first)).next, 1)
    await send(shop, 'activate', { target: state.target }, 409)
    await api('alpha', '/api/databases/' + orders.id, { expected: 503 })
    await insert(models.id, { title: 'Newer than backup' })
    assert.equal((await get(models.id)).total, 2002)
    const resume = await send(shop, 'inspect')
    assert.equal(resume.next, 1)
    await finish(shop, resume)
    assert.deepEqual(await get(orders.id), before)
    assert.equal((await get(customers.id)).items[0].id, firstCustomer.id)
    assert.equal((await get(models.id)).total, 2002)

    const live = await send(library, 'inspect')
    assert.equal(live.live, true)
    const parts = await archiveBatch(archive, library, 0)
    await send(library, 'upload', { target: live.target, first: 0, parts }, 409)
    await send(library, 'upload', { target: live.target, first: 0, parts, replace: true })
    assert.equal((await get(models.id)).total, 2002)
    await insert(models.id, { title: 'Concurrent edit' })
    await send(library, 'activate', { target: live.target, replace: true }, 409)
    assert.equal((await get(models.id)).total, 2003)
    await finish(library, await send(library, 'inspect'))
    assert.equal((await get(models.id)).total, 2001)
    assert.deepEqual(await upload(batch), receipt)
    assert.deepEqual(await get(orders.id), before)
    await create({ name: 'Additional table', storeId: models.id })
    await send(library, 'inspect', {}, 409)
    console.log('PASS: signed per-Database restore, resume, corruption and stale replacement rejection, no D1 row staging')
    await api('alpha', path, { method: 'PATCH', body: { version: 2, values: { [price]: null } } })
    assert.equal((await get(orders.id, { search: 'Order A' })).items[0].values[price], null)
    await api('alpha', '/api/databases/' + orders.id, { method: 'DELETE' })
    await api('alpha', '/api/data-trash', { method: 'POST', body: { type: 'database', id: orders.id, action: 'purge' } })
    assert.equal((await get(customers.id)).items[0].id, firstCustomer.id)
    console.log('PASS: Data tables, scoped access, 20 numeric fields, relation, sorting, backup, recovery and sibling survival')
  }
}
