import { repository } from './snapshots.mjs'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { DatabaseSync } from 'node:sqlite'
import { archiveDatabases } from '../shared/data-archive.ts'

export async function testSnapshots(api, id, runtime, origin, cookie) {
  const endpoint = '/api/servers/' + id + '/snapshots'
  const call = async (action, fields = {}) => (await api('alpha', endpoint, { method: 'POST', body: { action, ...fields } })).payload
  await api('alpha', endpoint, { method: 'POST', body: { action: 'start' }, actor: 'alpha-member', expected: 403 })
  const files = await runtime.getR2Bucket('FILES')
  const bucket = await runtime.getR2Bucket('BACKUPS')
  const prefix = 'servers/' + id + '/incremental/v1/'
  async function run(reconcile = false) {
    let { job } = await call('start', { reconcile })
    for (let n = 0; n < 300 && job.phase !== 'complete'; n++) {
      assert.notEqual(job.phase, 'failed', job.error)
      await new Promise(resolve => setTimeout(resolve, 200))
      job = (await call('status')).job
    }
    assert.equal(job.phase, 'complete')
    const signed = await (await bucket.get(prefix + 'snapshots/' + job.id + '.json')).json()
    return JSON.parse(signed.payload)
  }
  await files.put('fixture.snapshot', 'one copy only')
  const first = await run()
  assert.ok(first.databases.length && first.objects > 0)
  const next = await run()
  assert.deepEqual(next.databases, first.databases)
  assert.deepEqual(next.files, first.files)
  assert.ok(next.added < first.added)
  assert.equal((await call('list')).ids.length, 2)
  const download = async storeId => {
    const { response } = await api('alpha', endpoint, { method: 'POST', body: { action: 'download', id: first.id, storeId } })
    return Buffer.from(await response.arrayBuffer())
  }
  const only = await download(first.databases[0].storeId)
  assert.equal((await archiveDatabases(new Blob([only]))).length, 1)
  const tar = await download()
  assert.equal((await archiveDatabases(new Blob([tar]))).length, first.databases.length)
  const extract = path => execFileSync('tar', ['-xOf', '-', path], { input: tar, maxBuffer: 32000000 })
  const db = new DatabaseSync(':memory:')
  db.exec('PRAGMA foreign_keys=ON; BEGIN;')
  db.exec(extract('database').toString())
  db.exec('COMMIT;')
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), [])
  for (const record of first.databases) assert.equal(db.prepare('SELECT storage_key FROM data_stores WHERE id=?').get(record.storeId).storage_key, 'restore:' + record.archive)
  db.close()
  assert.ok(tar.includes('one copy only'))
  const repo = await repository({
    async read(path) {
      const object = await bucket.get(prefix + path)
      assert.ok(object, path)
      return new Uint8Array(await object.arrayBuffer())
    },
    async *list(folder) {
      const page = await bucket.list({ prefix: prefix + folder + '/' })
      assert.ok(!page.truncated)
      for (const o of page.objects) yield o.key.slice(prefix.length)
    },
    lock: () => bucket.put(prefix + 'maintenance', 'maintenance', { onlyIf: { etagDoesNotMatch: '*' } }),
    busy: () => bucket.head(prefix + 'writer'),
    remove: path => bucket.delete(prefix + path),
  }, id, 'alpha-server-secret-'.repeat(4))
  const form = new FormData()
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jGL8AAAAASUVORK5CYII=', 'base64')
  form.append('file', new File([png], 'icon.png', { type: 'image/png' }))
  const iconUrl = '/api/servers/' + id + '/icon'
  const request = new Request(origin + iconUrl, { method: 'PUT', headers: { Origin: origin, Cookie: cookie }, body: form })
  const result = await runtime.dispatchFetch(request.url, { method: 'PUT', headers: request.headers, body: await request.arrayBuffer() })
  assert.equal(result.status, 200)
  const withIcon = await run()
  assert.equal(withIcon.objects, first.objects + 1)
  await api('alpha', iconUrl, { method: 'DELETE' })
  const afterDelete = await run()
  assert.equal(afterDelete.objects, first.objects)
  const historical = await repo.open(withIcon.id)
  let recovered = false
  for await (const file of historical.files()) if (file.key.includes('/server/icon-')) {
    assert.deepEqual(Buffer.from(await new Response(historical.body(file)).arrayBuffer()), png)
    recovered = true
  }
  assert.ok(recovered)
  await files.delete('fixture.snapshot')
  const reconciled = await run(true)
  assert.equal(reconciled.objects, first.objects - 1)
  const latest = await repo.open(reconciled.id)
  const block = reconciled.core.tail[0]
  const path = prefix + 'blocks/' + block
  const original = await (await bucket.get(path)).arrayBuffer()
  await bucket.put(path, 'tampered')
  await assert.rejects(latest.block(block), /Corrupt snapshot block/)
  await bucket.delete(path)
  await assert.rejects(repo.prune(1), /incomplete/)
  assert.equal((await repo.list()).length, 5)
  await bucket.put(path, original)
  await bucket.put(prefix + 'writer', 'active')
  await assert.rejects(repo.prune(1), /active backup/)
  await bucket.delete(prefix + 'writer')
  const pruned = await repo.prune(1)
  assert.equal(pruned.snapshotsRemoved, 4)
  assert.ok(pruned.blocksRemoved > 0)
  assert.deepEqual(await repo.list(), [reconciled.id])
  for await (const hash of latest.payloads()) await latest.block(hash)
  console.log('PASS: journaled changes and deletes, historical file recovery, rescan, corrupt and missing block detection, active writer guard and pruning')
  console.log('PASS: incremental alarms, owner-only access, independent snapshot roots, unchanged Data reuse, signed single database and full SQL TAR recovery')
  return repo
}

// Runs last on the disposable alpha runtime. Recreate the cold catalog's
// pending references in Miniflare after testing the SQL import in clean SQLite.
export async function testDirectRecovery(api, serverId, runtime, repo) {
  const db = await runtime.getD1Database('DB')
  const files = await runtime.getR2Bucket('FILES')
  const bucket = await runtime.getR2Bucket('BACKUPS')
  const prefix = 'servers/' + serverId + '/incremental/v1/'
  const call = async (action, fields = {}, expected = 200, actor = 'alpha-owner') =>
    (await api('alpha', '/api/servers/' + serverId + '/snapshots', { method: 'POST', body: { action, ...fields }, expected, actor })).payload
  const wait = async (action, field) => {
    for (let n = 0; n < 600; n++) {
      const job = (await call(action))[field]
      if (['failed', 'complete'].includes(job.phase)) return job
      await new Promise(resolve => setTimeout(resolve, 100))
    }
    throw new Error('Snapshot timeout')
  }
  const model = Buffer.alloc(9 * 1024 * 1024, 55)
  await files.put('test/large-model', model, { httpMetadata: { contentType: 'model/test' }, customMetadata: { version: 'large' } })
  await files.put('test/empty', '')
  await call('start', { reconcile: true })
  const created = await wait('status', 'job')
  assert.equal(created.phase, 'complete', created.error)
  const { id } = created
  const view = await repo.open(id)
  const { restoreCatalog } = await import('./snapshots.mjs')
  const { readFile } = await import('node:fs/promises')
  const catalog = new DatabaseSync(':memory:')
  const dest = crypto.randomUUID()
  const execute = async (_, uuid, [kind, value]) => {
    assert.equal(uuid, dest)
    if (kind === '--command') return catalog.prepare(value).all()
    assert.equal(kind, '--file')
    catalog.exec('BEGIN;')
    catalog.exec(await readFile(value, 'utf8'))
    catalog.exec('COMMIT;')
  }
  const checkpoint = (await repo.list()).find(name => name.endsWith('-core'))
  await assert.rejects(restoreCatalog(await repo.open(checkpoint), dest, execute), /complete snapshot/)
  const sqlKey = prefix + 'blocks/' + await view.at(view.snapshot.core, 0)
  const originalSql = await (await bucket.get(sqlKey)).arrayBuffer()
  await bucket.put(sqlKey, 'incorrect SQL')
  await assert.rejects(restoreCatalog(view, dest, execute), /Corrupt snapshot block/)
  assert.equal(catalog.prepare('SELECT count(*) AS n FROM sqlite_master').get().n, 0)
  await bucket.put(sqlKey, originalSql)
  await restoreCatalog(view, dest, execute)
  await assert.rejects(restoreCatalog(view, dest, execute), /empty D1/)
  const marker = catalog.prepare("SELECT value FROM server_settings WHERE key='backup.restore'").get().value
  const inventory = await call('inspect', { id })
  assert.equal(inventory.cold, false)
  const record = view.snapshot.databases.find(item => item.tables.includes('Customers'))
  assert.ok(record)
  const storeId = record.storeId
  const original = async () => (await db.prepare('SELECT storage_key FROM data_stores WHERE id=?').bind(storeId).first()).storage_key
  const prior = await original()
  await call('recover', { id }, 409)
  await call('recover', { id, storeId }, 409)
  await call('recover', { id, storeId, replace: true }, 403, 'alpha-member')
  // No file reads are needed for a single database restore.
  const firstHash = await view.at(record.content, 0)
  const block = prefix + 'blocks/' + firstHash
  const saved = await (await bucket.get(block)).arrayBuffer()
  await bucket.put(block, 'corrupt')
  const select = { id, storeId, replace: true }
  await call('recover', select)
  const failed = await wait('recovery', 'recovery')
  assert.equal(failed.phase, 'failed')
  assert.match(failed.error, /Corrupt snapshot block/)
  assert.equal(await original(), prior)
  await bucket.put(block, saved)
  await call('recover', select)
  const single = await wait('recovery', 'recovery')
  assert.equal(single.phase, 'complete', single.error)
  assert.equal(single.databases, 1)
  assert.equal(single.objects, 0)
  assert.notEqual(await original(), prior)
  const rows = async () => (await api('alpha', '/api/databases/' + storeId)).payload.items
  const customers = await rows()
  assert.ok(customers.length)
  for (const entry of view.snapshot.databases) {
    const pending = catalog.prepare('SELECT storage_key FROM data_stores WHERE id=?').get(entry.storeId)
    assert.equal(pending.storage_key, 'restore:' + entry.archive)
    await db.prepare('UPDATE data_stores SET storage_key=? WHERE id=?').bind(pending.storage_key, entry.storeId).run()
  }
  catalog.close()
  await db.prepare("INSERT INTO server_settings VALUES ('backup.restore',?,datetime('now'))").bind(marker).run()
  assert.equal((await call('inspect', { id })).cold, true)
  await call('recover', { id }, 409)
  for (;;) {
    const page = await files.list({ limit: 100 })
    if (!page.objects.length) break
    await files.delete(page.objects.map(item => item.key))
  }
  let last
  for await (const file of view.files()) if (file.key === 'test/large-model') last = await view.at(file.content, 1)
  assert.ok(last)
  const missing = prefix + 'blocks/' + last
  const bytes = await (await bucket.get(missing)).arrayBuffer()
  await bucket.delete(missing)
  await call('recover', { id })
  const interrupted = await wait('recovery', 'recovery')
  assert.equal(interrupted.phase, 'failed')
  assert.equal(await files.head('test/large-model'), null)
  await bucket.put(missing, bytes)
  await call('recover', { id })
  const recovered = await wait('recovery', 'recovery')
  assert.equal(recovered.phase, 'complete', recovered.error)
  assert.equal(recovered.objects, inventory.objects)
  assert.equal(recovered.bytes, inventory.bytes)
  assert.equal(recovered.databases, inventory.databases.length)
  const file = await files.get('test/large-model')
  assert.equal(file.customMetadata.version, 'large')
  assert.equal(file.httpMetadata.contentType, 'model/test')
  assert.deepEqual(Buffer.from(await file.arrayBuffer()), model)
  assert.equal((await files.head('test/empty')).size, 0)
  assert.deepEqual(await rows(), customers)
  await call('recover', { id }, 409)
  console.log('PASS: direct SQL import, selective Data replacement, corrupt block refusal, interrupted multipart recovery, cold activation and replay refusal without TAR')
}
