import assert from 'node:assert/strict'

export async function testDataStores({ api, ids, db }) {
  const catalog = '/api/servers/' + ids.alpha
  const body = { name: 'Sales', table: 'Customers' }
  const { id } = (await api('alpha', catalog + '/data-stores', { method: 'POST', body })).payload
  await api('alpha', catalog + '/data-stores', { method: 'POST', body, expected: 409 })
  const path = '/api/data-stores/' + id
  const get = async (params = {}) => (await api('alpha', path + '?' + new URLSearchParams(params))).payload
  const post = async (action, body, expected = 200) => (await api('alpha', path + '/' + action, { method: 'POST', body, expected })).payload
  const column = async (table, name, type, target) => (await post('schema', { op: 'column', table, name, type, target })).id
  const customers = (await get()).table
  const customer = { op: 'insert', table: customers, request: crypto.randomUUID(), title: 'Alpine', values: {} }
  const first = (await post('rows', customer)).id
  assert.equal((await post('rows', customer)).id, first)
  assert.equal((await get()).rows.length, 1)
  const orders = (await post('schema', { op: 'table', name: 'Orders' })).id
  const price = await column(orders, 'Price', 'number')
  const client = await column(orders, 'Customer', 'relation', customers)
  await post('schema', { op: 'column', table: orders, name: 'price', type: 'text' }, 409)
  await post('schema', { op: 'rename', table: orders, field: price, name: 'Total' })
  const order = { op: 'insert', table: orders, title: 'Order', request: crypto.randomUUID(), values: { [price]: 4.5, [client]: first } }
  await post('rows', { ...order, values: { [price]: '4.50' } }, 400)
  await post('rows', { ...order, values: { [client]: crypto.randomUUID() } }, 409)
  await post('rows', { ...order, values: { [crypto.randomUUID()]: true } }, 400)
  const line = (await post('rows', order)).id
  const edit = { op: 'update', table: orders, id: line, version: 1, title: 'Order A', values: { [price]: 12 } }
  await post('rows', edit)
  await post('rows', edit, 409)
  await post('rows', { op: 'delete', table: customers, id: first, version: 1 }, 409)
  const page = await get({ table: orders })
  assert.equal(page.labels[first], 'Alpine')
  assert.equal(page.rows[0].values[price], 12)
  assert.equal(page.rows[0].version, 2)
  for (const amount of [null, 3, 12, 12, 17, null]) {
    await post('rows', { ...order, request: crypto.randomUUID(), values: { [price]: amount } })
  }
  for (const direction of ['asc', 'desc']) {
    const rows = []
    let after
    do {
      const page = await get({ table: orders, sort: price, direction, limit: 2, ...(after ? { after } : {}) })
      rows.push(...page.rows)
      assert.ok(rows.length <= 7)
      after = page.next
    } while (after)
    assert.equal(new Set(rows.map(row => row.id)).size, 7)
    assert.deepEqual(rows.map(row => row.values[price]), direction === 'asc' ? [null, null, 3, 12, 12, 12, 17] : [17, 12, 12, 12, 3, null, null])
  }
  assert.equal((await get({ table: orders, prefix: 'order a' })).rows[0].id, line)
  assert.equal((await get({ table: orders, prefix: '%' })).rows.length, 0)
  await api('beta', path, { expected: 404 })
  const list = async () => (await api('alpha', catalog + '/data-resources')).payload.stores
  assert.ok((await list()).some(entry => entry.id === id))
  const foreign = crypto.randomUUID()
  await db.prepare('INSERT INTO spaces(id,name) VALUES(?,?)').bind(foreign, 'Private').run()
  await db.prepare('UPDATE data_stores SET space_id=? WHERE id=?').bind(foreign, id).run()
  try {
    assert.ok(!(await list()).some(entry => entry.id === id))
    await api('alpha', path, { expected: 404 })
    await post('rows', order, 404)
  }
  finally {
    await db.prepare('UPDATE data_stores SET space_id=(SELECT id FROM spaces WHERE is_default=1) WHERE id=?').bind(id).run()
    await db.prepare('DELETE FROM spaces WHERE id=?').bind(foreign).run()
  }
  const before = await get({ table: orders })
  return async restored => {
    const key = restored.prepare('SELECT storage_key FROM data_stores WHERE id=?').get(id).storage_key
    assert.match(key, /^restore:/)
    const pages = restored.prepare('SELECT part,payload FROM data_restore_pages WHERE store_id=? ORDER BY part').all(id)
    assert.equal(pages.at(-1).payload, 'complete')
    await db.batch([
      db.prepare('UPDATE data_stores SET storage_key=? WHERE id=?').bind(key, id),
      ...pages.map(page => db.prepare('INSERT INTO data_restore_pages VALUES(?,?,?)').bind(id, page.part, page.payload)),
    ])
    assert.deepEqual(await get({ table: orders }), before)
    assert.equal((await post('rows', order)).id, line)
    assert.equal(await db.prepare('SELECT 1 FROM data_restore_pages WHERE store_id=?').bind(id).first(), null)
    await post('rows', { op: 'delete', table: orders, id: line, version: 2 })
    await post('rows', { op: 'delete', table: customers, id: first, version: 1 })
    assert.equal((await get()).rows.length, 0)
    await api('alpha', path, { method: 'DELETE' })
    await api('alpha', path, { expected: 404 })
    await api('alpha', '/api/data-trash', { method: 'POST', body: { type: 'store', id, action: 'restore' } })
    assert.equal((await get({ table: orders })).rows.length, 6)
    await api('alpha', path, { method: 'DELETE' })
    await api('alpha', '/api/data-trash', { method: 'POST', body: { type: 'store', id, action: 'purge' } })
    await api('alpha', path, { expected: 404 })
    console.log('PASS: multi-table Data, scoped access, relations, indexed cursors and recovery into fresh storage')
  }
}
