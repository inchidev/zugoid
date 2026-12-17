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
  const first = await insert(customers.id, { title: 'Alpine' })
  const price = orders.fields[19].id
  const client = orders.fields[20].id
  const order = { requestId: crypto.randomUUID(), title: 'Order', values: { [price]: 4.5, [client]: [first.id] } }
  const line = await insert(orders.id, order)
  assert.equal((await insert(orders.id, order)).id, line.id)
  const edit = { version: 1, title: 'Order A', values: { [price]: 12 } }
  const path = '/api/items/' + line.id + '/properties'
  await api('alpha', path, { method: 'PATCH', body: edit })
  await api('alpha', path, { method: 'PATCH', body: edit, expected: 409 })
  const page = await get(orders.id)
  assert.equal(page.linked[first.id].title, 'Alpine')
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
  return async restored => {
    const key = restored.prepare('SELECT storage_key FROM data_stores WHERE id=?').get(id).storage_key
    assert.match(key, /^restore:/)
    const pages = restored.prepare('SELECT part,payload FROM data_restore_pages WHERE store_id=? ORDER BY part').all(id)
    assert.equal(pages.at(-1).payload, 'complete')
    assert.equal(JSON.parse(pages[0].payload).tables.length, 2)
    await db.batch([
      db.prepare('UPDATE data_stores SET storage_key=? WHERE id=?').bind(key, id),
      ...pages.map(page => db.prepare('INSERT INTO data_restore_pages VALUES(?,?,?)').bind(id, page.part, page.payload)),
    ])
    assert.deepEqual(await get(orders.id), before)
    assert.equal((await get(customers.id)).items[0].id, first.id)
    assert.equal(await db.prepare('SELECT 1 FROM data_restore_pages WHERE store_id=?').bind(id).first(), null)
    await api('alpha', path, { method: 'PATCH', body: { version: 2, values: { [price]: null } } })
    assert.equal((await get(orders.id, { search: 'Order A' })).items[0].values[price], null)
    await api('alpha', '/api/databases/' + orders.id, { method: 'DELETE' })
    await api('alpha', '/api/data-trash', { method: 'POST', body: { type: 'database', id: orders.id, action: 'purge' } })
    assert.equal((await get(customers.id)).items[0].id, first.id)
    console.log('PASS: Data tables, scoped access, 20 numeric fields, relation, sorting, backup, recovery and sibling survival')
  }
}
