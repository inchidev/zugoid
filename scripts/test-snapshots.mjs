import { createHash } from 'node:crypto'
import { resolve } from 'node:path'
import { Miniflare, convertV4MiniflareOptions } from 'miniflare'
import { decryptSecret } from '../shared/encrypted-secret.ts'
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
  await api('alpha', endpoint, { method: 'POST', body: { action: 'rotateKey' }, actor: 'alpha-member', expected: 403 })
  const first = await run()
  assert.equal(await bucket.head(prefix + 'recovery-key.json'), null)
  const { key } = await call('rotateKey')
  assert.equal(key.split('.')[1], id)
  const keyPath = prefix + 'recovery-key.json'
  const secret = await decryptSecret(key.split('.')[2], keyPath, await (await bucket.get(keyPath)).json())
  assert.equal(secret, 'alpha-server-secret-'.repeat(4))
  const descriptor = prefix + 'releases/' + first.id + '.json'
  assert.equal(await decryptSecret(secret, descriptor, await (await bucket.get(descriptor)).json()), first.version)
  assert.ok(first.databases.length && first.objects > 0)
  const autoPath = prefix + 'cloudflare-key.json'
  const envelope = await (await bucket.get(autoPath)).json()
  const keys = await runtime.getKVNamespace('RECOVERY_KEYS')
  const wrappingKey = await keys.get('wrap:' + envelope.ref)
  assert.ok(wrappingKey)
  assert.ok(!JSON.stringify(envelope).includes(wrappingKey))
  assert.ok(!JSON.stringify(envelope).includes(secret))
  const scope = ':' + autoPath + ':' + envelope.ref
  assert.equal(await decryptSecret(wrappingKey, 'a'.repeat(32) + scope, envelope.wrapped), secret)
  await assert.rejects(decryptSecret(wrappingKey, 'b'.repeat(32) + scope, envelope.wrapped))
  assert.equal(await (await runtime.getKVNamespace('TICKETS')).get('wrap:' + envelope.ref), null)
  const next = await run()
  assert.deepEqual(await (await bucket.get(autoPath)).json(), envelope)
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
export async function testDirectRecovery(api, serverId, runtime, repo, classes) {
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
  await testInstallerRecovery(view, bucket, classes)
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

// Simulate D1's signed upload and atomic import locally. Both Workers run
// the actual deployment bundle with separate D1, R2 and DO namespaces.
async function testInstallerRecovery(view, source, classes) {
  const { serverId, id, version } = view.snapshot
  const origin = 'https://recovered.example.com'
  const prefix = 'servers/' + serverId + '/incremental/v1/'
  const url = 'https://import.r2.cloudflarestorage.com/upload'
  const config = { serverId, id, nonce: crypto.randomUUID(), worker: 'restored', bucket: 'backups', token: crypto.randomUUID() }
  let upload
  const target = new Miniflare(convertV4MiniflareOptions({ workers: [{
    name: 'recovery', modules: true, scriptPath: resolve(import.meta.dirname, '../.installer/bundle/index.js'),
    compatibilityDate: '2026-09-26', compatibilityFlags: ['nodejs_compat', 'global_fetch_strictly_public'],
    d1Databases: { DB: 'restored' }, r2Buckets: { BACKUPS: 'backups', FILES: 'files' }, kvNamespaces: { TICKETS: 'tickets' },
    durableObjects: Object.fromEntries(Object.entries(classes).map(([key, className]) => [key, { className, useSQLite: true }])),
    bindings: { PUBLIC_ORIGIN: origin, AUTH_SECRET: 'alpha-server-secret-'.repeat(4), ZUGOID_VERSION: version, ZUGOID_RECOVERY: JSON.stringify(config) },
    outboundService: async req => {
      assert.equal(req.url, url)
      assert.equal(req.method, 'PUT')
      assert.equal(req.headers.has('Authorization'), false)
      upload = Buffer.from(await req.arrayBuffer())
      assert.equal(Number(req.headers.get('content-length')), upload.length)
      return new Response(null, { headers: { etag: createHash('md5').update(upload).digest('hex') } })
    },
  }] }))
  try {
    const call = async (action, fields = {}) => (await target.dispatchFetch(origin + '/.zugoid/restore', {
      method: 'POST', headers: { Authorization: 'Bearer ' + config.token }, body: JSON.stringify({ action, ...fields }),
    })).json()
    const bucket = await target.getR2Bucket('BACKUPS')
    const db = await target.getD1Database('DB')
    const copy = async key => bucket.put(key, await (await source.get(key)).arrayBuffer())
    await copy(prefix + 'snapshots/' + id + '.json')
    let cursor
    do {
      const list = await source.list({ prefix: prefix + 'blocks/', cursor })
      for (const { key } of list.objects) await copy(key)
      cursor = list.truncated ? list.cursor : undefined
    } while (cursor)
    const discovery = () => target.dispatchFetch(origin + '/.well-known/zugoid')
    assert.equal((await discovery()).status, 503)
    assert.equal((await target.dispatchFetch(origin + '/.zugoid/restore', { method: 'POST' })).status, 503)
    const plan = await call('prepare')
    assert.match(plan.etag, /^[a-f0-9]{32}$/)
    assert.equal((await call('upload', { url: 'https://example.com/', size: plan.size })).phase, 'rejected')
    assert.equal((await call('upload', { url, size: plan.size })).etag, plan.etag)
    assert.equal(upload.length, plan.size)
    const sqlite = new DatabaseSync(':memory:')
    sqlite.exec('BEGIN')
    const batch = []
    let sql = upload.toString().trimStart()
    while (sql) {
      const statement = sqlite.prepare(sql).sourceSQL
      sqlite.exec(statement)
      batch.push(db.prepare(statement))
      sql = sql.slice(statement.length).trimStart()
    }
    sqlite.exec('COMMIT')
    sqlite.close()
    await db.batch(batch)
    assert.equal((await discovery()).status, 503)
    assert.equal((await call('begin')).phase, 'files')
    let state
    for (let i = 0; i < 600; i++) {
      state = await call('status')
      if (['complete', 'failed', 'rejected'].includes(state.phase)) break
      await new Promise(resolve => setTimeout(resolve, 100))
    }
    assert.equal(state.phase, 'complete')
    assert.equal((await (await discovery()).json()).id, serverId)
    assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM auth_sessions').first()).n, 0)
    assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM server_setup').first()).n, 0)
    assert.equal((await (await target.getR2Bucket('FILES')).head('test/large-model')).size, 9 * 1024 * 1024)
    assert.equal((await call('prepare')).phase, 'complete')
    console.log('PASS: /create isolated Worker, signed SQL stream, atomic D1 import, closed ingress, direct R2 and Data recovery, retained identity')
  } finally { await target.dispose() }
}
