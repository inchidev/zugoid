// Offline recovery must still work when the Worker and its DO index are gone.
// Only the explicitly confirmed prune command can mutate the backup bucket.
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { AwsClient } from 'aws4fetch'
import { build } from 'esbuild'
import { DatabaseSync } from 'node:sqlite'
import { pipeline } from 'node:stream/promises'
import { createWriteStream } from 'node:fs'
import { link, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'

function required(name) {
  if (!process.env[name]) throw new Error('Missing ' + name)
  return process.env[name]
}
function r2(prefix) {
  const endpoint = new URL(required('R2_ENDPOINT'))
  assert.ok(endpoint.protocol === 'https:' && !endpoint.username && !endpoint.password)
  const bucket = required('R2_BACKUP_BUCKET')
  assert.match(bucket, /^[a-z0-9-]+$/)
  const client = new AwsClient({
    accessKeyId: required('AWS_ACCESS_KEY_ID'), secretAccessKey: required('AWS_SECRET_ACCESS_KEY'),
    region: 'auto', service: 's3',
  })
  const base = endpoint.origin + '/' + bucket + '/'
  async function request(path, method = 'GET', init = {}) {
    const response = await client.fetch(base + path, { ...init, method, redirect: 'error' })
    if (!response.ok && !(method === 'HEAD' && response.status === 404)) throw new Error('Backup bucket ' + method + ' failed: ' + response.status)
    return response
  }
  return {
    async read(path) { return new Uint8Array(await (await request(prefix + path)).arrayBuffer()) },
    async *list(folder) {
      let cursor
      do {
        const query = new URLSearchParams({ 'list-type': '2', prefix: prefix + folder + '/' })
        if (cursor) query.set('continuation-token', cursor)
        const xml = await (await request('?' + query)).text()
        if (!/<ListBucketResult[ >]/.test(xml) || !/<IsTruncated>(true|false)<\/IsTruncated>/.test(xml)) throw new Error('Invalid inventory response')
        for (const match of xml.matchAll(/<Key>([^<]+)<\/Key>/g)) {
          assert.ok(match[1].startsWith(prefix + folder + '/'))
          yield match[1].slice(prefix.length)
        }
        cursor = xml.match(/<NextContinuationToken>([^<]+)<\/NextContinuationToken>/)?.[1]?.replaceAll('&amp;', '&')
        if (xml.includes('<IsTruncated>true</IsTruncated>') && !cursor) throw new Error('Incomplete inventory')
      } while (cursor)
    },
    async lock() { await request(prefix + 'maintenance', 'PUT', { headers: { 'If-None-Match': '*' }, body: crypto.randomUUID() }) },
    async busy() { return (await request(prefix + 'writer', 'HEAD')).ok },
    async remove(path) { await request(prefix + path, 'DELETE') },
  }
}

export async function repository(store, serverId, secret) {
  const bundle = await build({ entryPoints: [join(import.meta.dirname, '../shared/snapshot-store.ts')], format: 'esm', platform: 'node', bundle: true, write: false })
  const { readSnapshot } = await import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].contents).toString('base64'))
  const open = (id, read = store.read) => readSnapshot(read, serverId, id, secret)
  async function list() {
    const ids = []
    for await (const path of store.list('snapshots')) {
      assert.match(path, /^snapshots\/\d{17}-[0-9a-f-]{36}(-code|-core)?\.json$/)
      ids.push(path.slice(10, -5))
    }
    return ids.sort().reverse()
  }
  async function prune(keep) {
    assert.ok(Number.isSafeInteger(keep) && keep > 0)
    await store.lock()
    try {
      if (await store.busy()) throw new Error('Finish the active backup first')
      const ids = await list()
      if (!ids.length) throw new Error('No snapshots')
      // Release records and D1-only checkpoints must never evict a complete backup.
      const groups = ['code', 'core', 'full'].map(scope => ids.filter(id => (id.match(/-(code|core)$/)?.[1] ?? 'full') === scope))
      const retained = groups.flatMap(group => group.slice(0, keep))
      const expired = groups.flatMap(group => group.slice(keep))
      const dir = await mkdtemp(join(tmpdir(), 'zugoid-snapshot-'))
      const db = new DatabaseSync(join(dir, 'refs.sqlite'))
      try {
        db.exec('CREATE TABLE refs(path TEXT PRIMARY KEY) WITHOUT ROWID; BEGIN')
        const mark = db.prepare('INSERT OR IGNORE INTO refs VALUES (?)')
        const live = db.prepare('SELECT 1 FROM refs WHERE path=?')
        for (const id of retained) {
          const view = await open(id, async path => {
            if (path.startsWith('blocks/')) mark.run(path)
            return store.read(path)
          })
          for await (const hash of view.payloads()) {
            assert.match(hash, /^[a-f0-9]{64}$/)
            mark.run('blocks/' + hash)
          }
        }
        // Abort before deleting anything if any retained reference is absent.
        db.exec('CREATE TABLE inventory(path TEXT PRIMARY KEY) WITHOUT ROWID')
        const add = db.prepare('INSERT INTO inventory VALUES (?)')
        for await (const path of store.list('blocks')) {
          assert.match(path, /^blocks\/[a-f0-9]{64}$/)
          add.run(path)
        }
        db.exec('COMMIT')
        if (db.prepare('SELECT path FROM refs EXCEPT SELECT path FROM inventory LIMIT 1').get()) throw new Error('Retained snapshot is incomplete')
        if (await store.busy() || JSON.stringify(ids) !== JSON.stringify(await list())) throw new Error('Repository changed during cleanup')
        for (const id of expired) {
          await store.remove('snapshots/' + id + '.json')
          if (!/-(code|core)$/.test(id)) await store.remove('releases/' + id + '.json')
        }
        let removed = 0
        for (const { path } of db.prepare('SELECT path FROM inventory').iterate()) {
          if (!live.get(path)) { await store.remove(path); removed++ }
        }
        return { snapshotsRemoved: expired.length, blocksRemoved: removed }
      } finally { db.close(); await rm(dir, { recursive: true, force: true }) }
    } finally { await store.remove('maintenance') }
  }
  return { list, open, prune }
}

// Wrangler imports a complete SQL file as one D1 operation. Only the catalog
// goes through this machine. File and Data blocks stay in the backup bucket.
async function remoteD1(dir, databaseId, args) {
  assert.match(required('CLOUDFLARE_ACCOUNT_ID'), /^[a-f0-9]{32}$/)
  required('CLOUDFLARE_API_TOKEN')
  const config = join(dir, 'wrangler.json')
  await writeFile(config, JSON.stringify({ d1_databases: [{ binding: 'DESTINATION', database_id: databaseId, database_name: 'restore-' + databaseId }] }), { mode: 0o600 })
  const { stdout } = await promisify(execFile)('pnpm', ['exec', 'wrangler', 'd1', 'execute', 'DESTINATION',
    '--config', config, '--remote', '--yes', '--json', ...args], { cwd: join(import.meta.dirname, '..'), maxBuffer: 8 * 1024 * 1024 })
  const result = JSON.parse(stdout)
  assert.ok(Array.isArray(result) && result.length && result.every(item => item.success === true), 'D1 operation failed')
  return result[0].results
}

export async function restoreCatalog(view, databaseId, execute = remoteD1) {
  const { id, serverId, update, tables } = view.snapshot
  assert.match(databaseId, /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/)
  assert.match(id, /^\d{17}-[a-f0-9-]{36}$/, 'Select a complete snapshot')
  assert.ok(tables > 0 && (!update || update.scope === 'full'), 'Select a complete snapshot')
  const dir = await mkdtemp(join(tmpdir(), 'zugoid-recovery-'))
  const file = join(dir, 'catalog.sql')
  const marker = id + ':' + crypto.randomUUID()
  const query = sql => execute(dir, databaseId, ['--command', sql])
  try {
    async function* sql() {
      yield* view.catalog()
      yield "\nINSERT INTO server_settings(key,value,updated_at) VALUES('backup.restore','" + marker + "',datetime('now'));\n"
    }
    await pipeline(sql(), createWriteStream(file, { flags: 'wx', mode: 0o600 }))
    const existing = await query("SELECT name FROM sqlite_master WHERE name NOT GLOB 'sqlite_*' AND name NOT GLOB '_cf_*' LIMIT 1")
    assert.deepEqual(existing, [], 'Restore needs an empty D1 database')
    await execute(dir, databaseId, ['--file', file])
    const [saved] = await query("SELECT id, (SELECT value FROM server_settings WHERE key='backup.restore') AS marker FROM server_identity")
    assert.equal(saved?.id, serverId, 'Wrong Server after catalog import')
    assert.equal(saved.marker, marker, 'Recovery marker missing')
    assert.deepEqual(await query('PRAGMA foreign_key_check'), [], 'Catalog foreign key violation')
  } finally { await rm(dir, { recursive: true, force: true }) }
}

async function main([command, id, selector, output]) {
  const serverId = required('SERVER_ID')
  assert.match(serverId, /^[a-f0-9-]{36}$/)
  const repo = await repository(r2('servers/' + serverId + '/incremental/v1/'), serverId, required('AUTH_SECRET'))
  if (command === 'list') return console.log((await repo.list()).join('\n'))
  if (command === 'prune' && selector === '--yes') return console.log(await repo.prune(Number(id)))
  if (!id || !['check', 'restore', 'export', 'database', 'file', 'inspect'].includes(command)) throw new Error('Usage: list | restore ID --empty-d1 DATABASE_UUID | check ID | inspect ID | export ID PATH | database ID STORE PATH | file ID KEY PATH | prune KEEP --yes')
  const view = await repo.open(id)
  if (command === 'restore') {
    assert.equal(selector, '--empty-d1', 'Specify the UUID of an isolated, empty D1 database')
    await restoreCatalog(view, output)
    return console.log('Verified catalog restored. Connect the isolated Server with the original secret, backup bucket and empty files bucket. Finish recovery from Backups using snapshot', id)
  }
  if (command === 'check') {
    for await (const hash of view.payloads()) await view.block(hash)
    return console.log('Verified', id)
  }
  if (command === 'inspect') {
    console.log(view.snapshot.databases.map(({ storeId, tables }) => ({ storeId, tables })))
    for await (const file of view.files()) console.log(JSON.stringify({ key: file.key, size: file.size }))
    return
  }
  let stream
  if (command === 'file') {
    for await (const file of view.files()) if (file.key === selector) { stream = view.body(file); break }
    if (!stream) throw new Error('File not found')
  } else stream = view.archive(command === 'database' ? selector : undefined)
  const path = command === 'export' ? selector : output
  assert.ok(path)
  const temp = path + '.' + crypto.randomUUID() + '.partial'
  try {
    await pipeline(stream, createWriteStream(temp, { flags: 'wx', mode: 0o600 }))
    await link(temp, path)
  } finally { await rm(temp, { force: true }) }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main(process.argv.slice(2))
