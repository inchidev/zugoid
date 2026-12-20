import { decryptSecret, encryptSecret, type EncryptedSecret } from '../shared/encrypted-secret'
import { serverVersion } from '../server/utils/version'
import type { SnapshotUpdate } from '../shared/server-updates'
import { LocalSnapshotStore } from './local-snapshot-store'
import { archiveKey, signPart } from '../shared/data-archive-signature'
import type { StoreRpc } from '../shared/data-store'
import { fileStorage } from '../shared/file-storage'
import { getServerId } from '../shared/server-id'
import { blocks, digest, encoder, snapshotPrefix, type Blocks, type DatabaseRecord, type FileRecord, type Snapshot } from '../shared/snapshot-store'
import { readServerSetting } from '../shared/server-settings'
import { recoverySetting, type SnapshotPhase, type SnapshotProgress, type SnapshotStatus } from '../shared/snapshots'
import { snapshotSql, type SqlCursor } from '../shared/storage-backup'
import type { ZugoidEnv } from './env'

type Store = { id: string; key: string; catalog: string }
type Cached = { key: string; revision: number; record: DatabaseRecord }
type Job = {
  root: Snapshot; phase: SnapshotPhase; failures: number; error?: string; cursor?: string
  file?: { record: FileRecord; offset: number; token: string }
  shard?: { id: string; after: string; pages: Blocks }
  database?: Cached & { table: number; after: string }
  stores?: Store[]; sql?: SqlCursor
}
// Settle the entire batch before an alarm checkpoints or retries. Rejecting
// early would let a sibling commit a dirty token during the next attempt.
const concurrency = 4
async function batch<T, R>(items: T[], run: (item: T) => Promise<R>) {
  const results = await Promise.allSettled(items.map(run))
  return results.map(result => {
    if (result.status === 'rejected') throw result.reason
    return result.value
  })
}
const partSize = 8 * 1024 * 1024
const json = (value: unknown) => encoder.encode(JSON.stringify(value))
const status = (job: Job): SnapshotStatus => ({
  id: job.root.id, createdAt: job.root.createdAt, added: job.root.added, phase: job.error ? 'failed' : job.phase, error: job.error,
})

// Only the dedicated backup DO owns the journal and the incremental index.
export class IncrementalBackup {
  constructor(private storage: DurableObjectStorage, private env: ZugoidEnv) {
    if (!env.AUTH_SECRET || (env.FILES && (!env.BACKUPS || env.BACKUPS === env.FILES))) throw new Error('A separate backup bucket and Server secret are required')
    storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS writes (id TEXT PRIMARY KEY, keys TEXT NOT NULL, expires INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS dirty (key TEXT PRIMARY KEY, token TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS objects (key TEXT PRIMARY KEY, shard TEXT NOT NULL, record TEXT NOT NULL, size INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS by_shard ON objects(shard,key);
      CREATE TABLE IF NOT EXISTS shards (id TEXT PRIMARY KEY, hash TEXT);
      CREATE TABLE IF NOT EXISTS stores (id TEXT PRIMARY KEY, value TEXT NOT NULL);
    `)
  }
  private get sql() { return this.storage.sql }
  private get kv() { return this.storage.kv }
  get local() { return new LocalSnapshotStore(this.storage) }
  private get bucket() { return this.env.BACKUPS ?? this.local }
  private get job() { return this.kv.get<Job>('job') }
  private path(job: Job, name: string) { return snapshotPrefix(job.root.serverId) + name }

  dirty(keys: string[], write?: string, finished = false) {
    if (write && !finished) {
      this.sql.exec('INSERT OR REPLACE INTO writes VALUES (?,?,?)', write, JSON.stringify(keys), Date.now() + 15 * 60000)
      return
    }
    if (write) this.sql.exec('DELETE FROM writes WHERE id=?', write)
    for (const key of keys) this.sql.exec('INSERT OR REPLACE INTO dirty VALUES (?,?)', key, crypto.randomUUID())
  }
  status() { const job = this.job; return job ? status(job) : null }

  progress(requestId: string, requestedAt: string): SnapshotProgress | null {
    const job = this.job
    if (!job || job.root.update?.requestId !== requestId || job.root.update.requestedAt !== requestedAt) return null
    const phase = job.error ? 'failed' : job.phase
    switch (phase) {
      case 'files':
      case 'index': {
        const query = phase === 'files' ? 'SELECT count(*) AS n FROM dirty' : 'SELECT count(*) AS n FROM shards WHERE hash IS NULL'
        return { phase, remaining: this.sql.exec<{ n: number }>(query).toArray()[0]!.n }
      }
      case 'databases': return { phase, completed: job.root.databases.length, total: job.stores?.length ?? 0 }
      case 'catalog': return { phase, completed: job.sql?.table ?? 0, tables: job.sql?.tables ?? 0, rows: job.sql?.rows ?? 0 }
      default: return { phase }
    }
  }

  async startUpdate(update: SnapshotUpdate) {
    const old = this.job
    const matches = (other?: SnapshotUpdate) => other?.requestId === update.requestId && other.requestedAt === update.requestedAt
    if (matches(old?.root.update)) return status(old!)
    const last = this.kv.get<{ update: SnapshotUpdate; status: SnapshotStatus }>('lastUpdate')
    if (last && matches(last.update)) return last.status
    // A scheduled snapshot must finish first. It cannot serve as this job's receipt.
    if (old && !old.error && old.phase !== 'complete') return null
    return this.start(false, update)
  }

  async start(reconcile = false, update?: SnapshotUpdate) {
    if (await readServerSetting(this.env.DB, recoverySetting)) throw new Error('Finish Server recovery before taking a snapshot')
    const version = serverVersion(this.env)
    const serverId = await getServerId(this.env.DB)
    const old = this.job
    if (old && old.phase !== 'complete' && !old.error) {
      if (await this.storage.getAlarm() === null) await this.storage.setAlarm(Date.now())
      return status(old)
    }
    const createdAt = new Date().toISOString()
    if (update && (update.serverId !== serverId || update.sourceVersion !== version)) throw new Error('Server changed during the update')
    const partial = update && update.scope !== 'full'
    const id = createdAt.replace(/[^0-9]/g, '') + '-' + crypto.randomUUID() + (partial ? '-' + update.scope : '')
    const scope = serverId + ':' + (this.env.BACKUPS ? this.env.BACKUP_BUCKET_NAME || 'binding' : 'local')
    const reset = reconcile || this.kv.get('scope') !== scope || !!old?.error
    const job: Job = {
      phase: partial ? update.scope === 'code' ? 'publish' : 'catalog' : reset ? 'inventory' : 'files', failures: 0,
      root: { format: 1, update, id, serverId, version, createdAt, core: blocks(), databases: [], files: [], tables: 0, rows: 0, bytes: 0, objects: 0, added: 0 },
    }
    const lock = this.path(job, 'writer')
    await this.bucket.put(lock, id)
    if (await this.bucket.head(this.path(job, 'maintenance'))) {
      await this.bucket.delete(lock)
      throw new Error('Backup maintenance is running')
    }
    if (partial && old?.error) this.kv.delete('scope')
    if (!partial && reset) {
      this.sql.exec('DELETE FROM objects; DELETE FROM shards; DELETE FROM stores;')
      this.kv.put('totals', { objects: 0, bytes: 0 })
      this.kv.put('scope', scope)
    }
    this.kv.put('job', job)
    await this.storage.setAlarm(Date.now())
    return status(job)
  }

  // Checkpoint progress after each bounded batch. All writes are idempotent.
  async step() {
    const job = this.job
    if (!job || job.error || job.phase === 'complete') return
    await this.storage.setAlarm(Date.now() + 120000)
    try {
      if (job.root.version !== serverVersion(this.env)) throw new Error('Release changed during backup. Start a new snapshot.')
      switch (job.phase) {
        case 'inventory': await this.inventory(job); break
        case 'files': await this.files(job); break
        case 'index': await this.index(job); break
        case 'databases': await this.databases(job); break
        case 'catalog': await this.catalog(job); break
        case 'publish': await this.publish(job); break
      }
      job.failures = 0
      this.kv.put('job', job)
    } catch (error) {
      const previous = this.job!
      // Some siblings may already have stored blocks before a batch failed.
      previous.root.added = job.root.added
      if (++previous.failures >= 5) previous.error = error instanceof Error ? error.message.slice(0, 300) : 'Snapshot failed'
      this.kv.put('job', previous)
      if (previous.error) { await this.storage.deleteAlarm(); return }
      await this.storage.setAlarm(Date.now() + 1000 * 2 ** previous.failures)
      return
    }
    if (this.job?.phase === 'complete') await this.storage.deleteAlarm()
    else await this.storage.setAlarm(Date.now() + (job.phase === 'publish' ? 1000 : 10))
  }

  private readonly saving = new Map<string, Promise<string>>()
  private async save(job: Job, bytes: Uint8Array<ArrayBuffer>) {
    const hash = await digest(bytes)
    const existing = this.saving.get(hash)
    if (existing) return existing
    const write = this.writeBlock(job, bytes, hash)
    this.saving.set(hash, write)
    try { return await write } finally { this.saving.delete(hash) }
  }

  private async writeBlock(job: Job, bytes: Uint8Array<ArrayBuffer>, hash: string) {
    const key = this.path(job, 'blocks/' + hash)
    const known = await this.bucket.head(key)
    if (known) {
      if (known.size !== bytes.length) throw new Error('Incorrect backup block size')
    } else {
      const stored = await this.bucket.put(key, bytes, { sha256: hash })
      if (!stored || stored.size !== bytes.length) throw new Error('Incomplete backup block')
      job.root.added += bytes.length
    }
    return hash
  }
  private async append(job: Job, list: Blocks, bytes: Uint8Array<ArrayBuffer>) {
    list.tail.push(await this.save(job, bytes))
    if (list.tail.length === 256) {
      list.pages.push(await this.save(job, json(list.tail)))
      list.tail = []
    }
  }

  private async inventory(job: Job) {
    const page = await fileStorage(this.env).list({ cursor: job.cursor, limit: 500 })
    this.dirty(page.objects.map(o => o.key))
    job.cursor = page.cursor
    if (!page.truncated) job.phase = 'files'
  }

  private async files(job: Job) {
    const files = fileStorage(this.env)
    let bytes = 0
    for (let n = 0; n < 48 && bytes < 64 * 1024 * 1024;) {
      const pending = job.file
      const rows = this.sql.exec<{ key: string; token: string }>(
        'SELECT key,token FROM dirty WHERE key>=? ORDER BY key LIMIT ?', pending?.record.key ?? '', pending ? 1 : Math.min(concurrency, 48 - n),
      ).toArray()
      if (pending && rows[0]?.token !== pending.token) { job.file = undefined; continue }
      if (!rows.length) { job.phase = 'index'; return }
      const entries = await batch(rows, async ({ key, token }) => {
        if (pending) return { key, token, record: pending.record }
        const meta = await files.head(key)
        if (!meta) return { key, token, record: undefined }
        const { size, etag, httpMetadata, customMetadata, storageClass, uploaded } = meta
        return { key, token, record: { key, size, etag, httpMetadata, customMetadata, storageClass, uploadedAt: uploaded.toISOString(), content: blocks() } }
      })
      // Keep one resumable large file and at most four MiB of small files in flight.
      const large = entries.findIndex(entry => (entry.record?.size ?? 0) > 1024 * 1024)
      const selected = large < 0 ? entries : entries.slice(0, Math.max(1, large))
      n += selected.length
      await batch(selected, async ({ key, token, record }) => {
        const offset = pending?.offset ?? 0
        if (record && offset < record.size) {
          const length = Math.min(partSize, record.size - offset)
          const obj = await files.get(key, { onlyIf: { etagMatches: record.etag }, range: { offset, length } })
          if (!obj?.body) throw new Error('File changed during backup')
          const part = new Uint8Array(await obj.arrayBuffer())
          if (part.length !== length) throw new Error('Incomplete file range')
          await this.append(job, record.content, part)
          bytes += length
          if (offset + length < record.size) { job.file = { token, record, offset: offset + length }; return }
        }
        const shard = (await digest(encoder.encode(key))).slice(0, 2)
        this.storage.transactionSync(() => {
          if (!this.sql.exec('DELETE FROM dirty WHERE key=? AND token=? RETURNING key', key, token).toArray().length) return
          const old = this.sql.exec<{ size: number }>('SELECT size FROM objects WHERE key=?', key).toArray()[0]
          const totals = this.kv.get<{ objects: number; bytes: number }>('totals') ?? { objects: 0, bytes: 0 }
          totals.objects += Number(!!record) - Number(!!old)
          totals.bytes += (record?.size ?? 0) - (old?.size ?? 0)
          this.kv.put('totals', totals)
          if (record) this.sql.exec('INSERT OR REPLACE INTO objects VALUES (?,?,?,?)', key, shard, JSON.stringify(record), record.size)
          else this.sql.exec('DELETE FROM objects WHERE key=?', key)
          this.sql.exec('INSERT OR REPLACE INTO shards VALUES (?,NULL)', shard)
        })
        if (pending) job.file = undefined
      })
    }
  }

  private async index(job: Job) {
    for (let n = 0; n < 32;) {
      const shards = job.shard ? [job.shard] : this.sql.exec<{ id: string }>(
        'SELECT id FROM shards WHERE hash IS NULL LIMIT ?', concurrency,
      ).toArray().map(({ id }) => ({ id, after: '', pages: blocks() }))
      if (!shards.length) { job.phase = 'databases'; return }
      const pages = []
      for (const shard of shards) {
        const rows = this.sql.exec<{ key: string; record: string }>('SELECT key,record FROM objects WHERE shard=? AND key>? ORDER BY key LIMIT 129', shard.id, shard.after)
        const page: FileRecord[] = []
        let bytes = 0, more = false
        for (const row of rows) {
          if (page.length === 128 || bytes >= 256000) { more = true; break }
          page.push(JSON.parse(row.record))
          shard.after = row.key
          bytes += row.record.length
        }
        pages.push({ shard, page, more })
        // Only one cursor is persisted for a multi-page shard.
        if (more) break
      }
      n += pages.length * 2
      await batch(pages, async ({ shard, page, more }) => {
        if (page.length) await this.append(job, shard.pages, json(page))
        if (more) { job.shard = shard; return }
        const hash = await this.save(job, json(shard.pages))
        this.sql.exec('UPDATE shards SET hash=? WHERE id=?', hash, shard.id)
        if (job.shard === shard) job.shard = undefined
      })
    }
  }

  private async listStores() {
    return (await this.env.DB.prepare('SELECT id,storage_key AS key,catalog_revision AS catalog FROM data_stores ORDER BY id').all<Store>()).results
  }
  private async databases(job: Job) {
    job.stores ??= await this.listStores()
    const store = job.stores[job.root.databases.length]
    if (!store) { job.phase = 'catalog'; return }
    if (/^(purge|restore):/.test(store.key)) throw new Error('Finish database recovery or deletion before backing up')
    const db = this.env.DATA_DO!.getByName(store.key) as unknown as StoreRpc
    const snapshot = await db.snapshot()
    if (!job.database || job.database.revision !== snapshot.revision) {
      const prior = this.sql.exec<{ value: string }>('SELECT value FROM stores WHERE id=?', store.id).toArray()[0]
      const cached: Cached | undefined = prior && JSON.parse(prior.value)
      if (cached && cached.key === store.key && cached.record.catalog === store.catalog && cached.revision === snapshot.revision) {
        job.root.databases.push(cached.record)
        job.database = undefined
        return
      }
      const names = await this.env.DB.prepare('SELECT d.name FROM database_definitions d JOIN data_store_tables t ON d.id=t.table_id WHERE t.store_id=? ORDER BY d.created_at,d.id').bind(store.id).all<{ name: string }>()
      const record = { archive: crypto.randomUUID(), storeId: store.id, catalog: store.catalog, tables: names.results.map(row => row.name), content: blocks() }
      job.database = { record, key: store.key, revision: snapshot.revision, table: 0, after: '' }
      await this.append(job, record.content, json(snapshot))
    }
    const current = job.database
    for (let n = 0; n < 48; n++) {
      const table = snapshot.tables[current.table]
      if (!table) {
        if (await db.revision() !== current.revision) throw new Error('Data changed during snapshot')
        if (current.record.content.tail.length) {
          current.record.content.pages.push(await this.save(job, json(current.record.content.tail)))
          current.record.content.tail = []
        }
        this.sql.exec('INSERT OR REPLACE INTO stores VALUES (?,?)', store.id, JSON.stringify(current))
        job.root.databases.push(current.record)
        job.database = undefined
        return
      }
      const chunk = await db.chunk(current.revision, table.id, current.after)
      if (!chunk.rows.length) { current.table++; current.after = ''; continue }
      await this.append(job, current.record.content, json(chunk))
      current.after = String(chunk.rows.at(-1)![0])
    }
  }

  private async catalog(job: Job) {
    const archives = new Map(job.root.databases.map(db => [db.storeId, db.archive]))
    const cursor = job.sql ??= { table: -1, offset: 0, rows: 0, tables: 0 }
    let buffer = ''
    for await (const sql of snapshotSql(this.env.DB, archives, cursor, job.root.update?.scope === 'core')) {
      buffer += sql
      if (buffer.length >= 256000) {
        await this.append(job, job.root.core, encoder.encode(buffer))
        buffer = ''
      }
    }
    if (buffer) await this.append(job, job.root.core, encoder.encode(buffer))
    if (cursor.table > cursor.tables) {
      job.root.rows = cursor.rows
      job.root.tables = cursor.tables
      job.phase = 'publish'
    }
  }

  private async reconcile(job: Job) {
    // Reconcile interrupted writes too, including a crash immediately after
    // the live PUT succeeded but before its completion notification.
    for (const row of this.sql.exec<{ keys: string }>('DELETE FROM writes WHERE expires<=? RETURNING keys', Date.now()).toArray())
      this.dirty(JSON.parse(row.keys))
    if (this.sql.exec('SELECT 1 FROM writes LIMIT 1').toArray().length) return false
    if (this.sql.exec('SELECT 1 FROM dirty LIMIT 1').toArray().length || JSON.stringify(await this.listStores()) !== JSON.stringify(job.stores)) {
      job.phase = 'files'
      job.root.databases = []
      job.root.core = blocks()
      job.stores = undefined
      job.sql = undefined
      return
    }
    const root = job.root
    root.files = this.sql.exec<{ hash: string }>('SELECT hash FROM shards ORDER BY id').toArray().map(row => row.hash)
    Object.assign(root, this.kv.get('totals'))
    return true
  }

  // Keep the key outside the bucket and outside every live resource. The
  // immutable KV key name makes retries safe even across KV propagation lag.
  private async ensureAccountRecovery(job: Job) {
    const { RECOVERY_KEYS: keys, BACKUPS: bucket, AUTH_SECRET: secret } = this.env
    if (!keys || !bucket || !secret) return
    const account = this.env.ACCOUNT_ID || this.env.ZUGOID_ACCOUNT_ID
    if (!account || !/^[a-f0-9]{32}$/.test(account)) throw new Error('Missing Cloudflare recovery account')
    const path = this.path(job, 'cloudflare-key.json')
    const previous = await bucket.get(path)
    if (previous && previous.size < 4096) {
      const saved = await previous.json<{ ref: string; wrapped: EncryptedSecret }>().catch(() => null)
      if (saved && /^[a-f0-9-]{36}$/.test(saved.ref)) {
        const key = await keys.get('wrap:' + saved.ref)
        if (key && await decryptSecret(key, account + ':' + path + ':' + saved.ref, saved.wrapped).catch(() => null) === secret) return
      }
    }
    const ref = crypto.randomUUID()
    const key = Array.from(crypto.getRandomValues(new Uint8Array(32)), byte => byte.toString(16).padStart(2, '0')).join('')
    const wrapped = await encryptSecret(key, account + ':' + path + ':' + ref, secret)
    await keys.put('wrap:' + ref, key)
    await bucket.put(path, JSON.stringify({ ref, wrapped }))
  }

  private async publish(job: Job) {
    const root = job.root
    if (!root.update || root.update.scope === 'full') {
      if (!await this.reconcile(job)) return
    }
    const signature = await signPart(await archiveKey(this.env.AUTH_SECRET!), 'snapshot:' + root.serverId + ':' + root.id, -2, JSON.stringify(root))
    const path = this.path(job, 'snapshots/' + root.id + '.json')
    const body = JSON.stringify(signature)
    // The installer can identify the exact release without reading the
    // manifest (which includes database and table names).
    if (this.env.BACKUPS && (!root.update || root.update.scope === 'full')) {
      await this.ensureAccountRecovery(job)
      const descriptor = this.path(job, 'releases/' + root.id + '.json')
      await this.env.BACKUPS.put(descriptor, JSON.stringify(await encryptSecret(this.env.AUTH_SECRET!, descriptor, root.version)))
    }
    await this.bucket.put(path, body)
    if (await (await this.bucket.get(path))?.text() !== body) throw new Error('Snapshot publication failed')
    await this.bucket.delete(this.path(job, 'writer'))
    job.phase = 'complete'
    if (root.update) this.kv.put('lastUpdate', { update: root.update, status: status(job) })
  }
}
