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
