import type { StoreRpc } from '../shared/data-store'
import { getServerId } from '../shared/server-id'
import { readServerSetting } from '../shared/server-settings'
import { decoder, digest, readSnapshot, snapshotPrefix, type Blocks, type DatabaseRecord, type FileRecord } from '../shared/snapshot-store'
import { recoverySetting, type RecoveryStatus } from '../shared/snapshots'
import { snapshotBytes } from '../server/utils/update-snapshot'
import { signalDataChanged } from './data-events'
import type { ZugoidEnv } from './env'

type View = Awaited<ReturnType<typeof readSnapshot>>
type Copy = { original: string; revision: number; target: string }
type Job = RecoveryStatus & {
  marker?: string; finishing?: boolean; serverId: string; shard: number; page: number; index: number
  part: number; upload?: string; copy?: Copy; failures: number
}

function status(job: Job): RecoveryStatus {
  const { id, storeId, phase, objects, bytes, databases, parts, error } = job
  return { id, storeId, phase: error ? 'failed' : phase, objects, bytes, databases, parts, error }
}

// One named DO per Server. A complete recovery can only continue a catalog
// imported into a fresh destination. A single database can also be replaced
// on a live Server after explicit confirmation and a revision check.
export class SnapshotRecovery {
  constructor(private storage: DurableObjectStorage, private env: ZugoidEnv) {}
  private get job() { return this.storage.kv.get<Job>('restore') }
  private save(job: Job) { this.storage.kv.put('restore', job) }
  status() { const job = this.job; return job ? status(job) : null }
  private db(key: string) { return this.env.DATA_DO!.getByName(key) as unknown as StoreRpc }
  private async open(serverId: string, id: string) {
    const prefix = snapshotPrefix(serverId)
    const view = await readSnapshot(path => snapshotBytes(this.env, prefix + path), serverId, id, this.env.AUTH_SECRET!)
    if (view.snapshot.update && view.snapshot.update.scope !== 'full') throw new Error('Select a complete snapshot')
    return view
  }
  private async current(record: DatabaseRecord) {
    const row = await this.env.DB.withSession('first-primary').prepare('SELECT storage_key AS key,catalog_revision AS catalog FROM data_stores WHERE id=?')
      .bind(record.storeId).first<{ key: string; catalog: string }>()
    if (!row || row.catalog !== record.catalog || row.key.startsWith('purge:')) throw new Error('Restore the matching database catalog first')
    if (row.key.startsWith('restore:') && row.key.split(':')[1] !== record.archive) throw new Error('Wrong database snapshot')
    return row.key
  }
  private async prepare(record: DatabaseRecord, replace = false): Promise<Copy> {
    const original = await this.current(record)
    const pending = original.startsWith('restore:')
    if (!pending && !replace) throw new Error('Confirm replacement of the live database')
    const revision = pending ? 0 : await this.db(original).revision()
    return { original, revision, target: 'copy:' + record.archive + ':' + crypto.randomUUID() }
  }

  async start(id: string, storeId?: string, replace = false) {
    const previous = this.job
    const serverId = await getServerId(this.env.DB)
    const marker = await readServerSetting(this.env.DB, recoverySetting)
    if (!storeId && (!marker?.startsWith(id + ':') || !this.env.FILES || !this.env.BACKUPS || this.env.BACKUPS === this.env.FILES))
      throw new Error('A fresh catalog and separate recovery bucket are required')
    if (storeId && marker) throw new Error('Finish the Server recovery first')
    if (previous && previous.phase !== 'complete' && !previous.error) {
      if (previous.id !== id || previous.storeId !== storeId) throw new Error('Another recovery is running')
      if (await this.storage.getAlarm() === null) await this.storage.setAlarm(Date.now())
      return status(previous)
    }
    const view = await this.open(serverId, id)
    const job: Job = {
      id, storeId, serverId, marker: marker ?? undefined, phase: storeId ? 'databases' : 'files',
      shard: 0, page: 0, index: 0, part: 0, objects: 0, bytes: 0, databases: 0, parts: 0, failures: 0,
    }
    if (previous?.error && previous.id === id && previous.serverId === serverId && previous.storeId === storeId && previous.marker === job.marker) {
      Object.assign(job, previous, { error: undefined, failures: 0 })
      // A stale multipart session may have expired while the operator repaired
      // the repository. Restart only this object, never the completed files.
      if (job.upload) {
        const page = await view.at(JSON.parse(decoder.decode(await view.block(view.snapshot.files[job.shard]!))), job.page)
        const file: FileRecord = JSON.parse(decoder.decode(await view.block(page!)))[job.index]
        await this.env.FILES!.resumeMultipartUpload(file.key, job.upload).abort().catch(() => {})
        job.upload = undefined
        job.part = 0
      }
    } else if (!storeId && (await this.env.FILES!.list({ limit: 1 })).objects.length) {
      throw new Error('Whole Server recovery requires an empty destination bucket')
    }
    if (storeId) {
      const record = view.snapshot.databases.find(db => db.storeId === storeId)
      if (!record) throw new Error('Missing database')
      const current = await this.current(record)
      if (!current.startsWith('restore:') && !replace) throw new Error('Confirm replacement of the live database')
      if (!job.copy || (current !== job.copy.target && (job.copy.original !== current ||
          (!current.startsWith('restore:') && job.copy.revision !== await this.db(current).revision())))) {
        job.copy = await this.prepare(record, replace)
        job.parts = 0
      }
    }
    this.save(job)
    await this.storage.setAlarm(Date.now())
    return status(job)
  }

  async step() {
    const job = this.job
    if (!job || job.error || job.phase === 'complete') return
    await this.storage.setAlarm(Date.now() + 120000)
    try {
      if (job.serverId !== await getServerId(this.env.DB)) throw new Error('Server identity changed')
      const view = await this.open(job.serverId, job.id)
      if (job.marker) {
        const marker = await readServerSetting(this.env.DB, recoverySetting)
        // The final DELETE may have committed just before the alarm was evicted.
        if (job.marker !== marker && !(job.finishing && !marker)) throw new Error('Recovery catalog changed')
      }
      if (job.phase === 'files') await this.files(job, view)
      else await this.database(job, view)
      job.failures = 0
      this.save(job)
    } catch (cause) {
      const saved = this.job!
      if (++saved.failures >= 4) saved.error = cause instanceof Error ? cause.message.slice(0, 240) : 'Recovery paused'
      this.save(saved)
      if (saved.error) await this.storage.deleteAlarm()
      else await this.storage.setAlarm(Date.now() + 500 * 2 ** saved.failures)
      return
    }
    if (this.job?.phase === 'complete') await this.storage.deleteAlarm()
    else await this.storage.setAlarm(Date.now() + 10)
  }

  private async files(job: Job, view: View) {
    const root = view.snapshot
    const shard = root.files[job.shard]
    if (!shard) {
      if (job.objects !== root.objects || job.bytes !== root.bytes) throw new Error('Incomplete snapshot inventory')
      job.phase = 'databases'
      return
    }
    const pages: Blocks = JSON.parse(decoder.decode(await view.block(shard)))
    const page = await view.at(pages, job.page)
    if (!page) { job.shard++; job.page = 0; return }
    const entries: FileRecord[] = JSON.parse(decoder.decode(await view.block(page)))
    let bytes = 0
    for (let n = 0; n < 12 && bytes < 32 * 1024 * 1024; n++) {
      const file = entries[job.index]
      if (!file) { job.page++; job.index = 0; return }
      const before = job.part
      if (await this.file(job, view, file)) {
        job.objects++
        job.bytes += file.size
        job.index++
        job.part = 0
        job.upload = undefined
      }
      bytes += Math.min(file.size - before * partSize, partSize)
      this.save(job)
    }
  }

  private async file(job: Job, view: View, file: FileRecord) {
    const bucket = this.env.FILES!
    const httpMetadata = { ...file.httpMetadata as R2HTTPMetadata }
    if (httpMetadata.cacheExpiry) httpMetadata.cacheExpiry = new Date(httpMetadata.cacheExpiry)
    const options: R2MultipartOptions = { httpMetadata, customMetadata: file.customMetadata as Record<string, string> | undefined, storageClass: file.storageClass }
    const offset = job.part * partSize
    const length = Math.min(file.size - offset, partSize)
    const hash = await view.at(file.content, job.part)
    if (length < 0 || !!hash !== !!length) throw new Error('Invalid snapshot file length')
    if (offset + length === file.size && await view.at(file.content, job.part + 1)) throw new Error('Unexpected trailing file block')
    const prior = await bucket.head(file.key)
    // A successful PUT/complete can precede the durable cursor write. Never
    // overwrite on replay. Verify the already committed bytes by range.
    if (prior) {
      if (prior.size !== file.size) throw new Error('Destination object conflict')
      if (length) {
        const obj = await bucket.get(file.key, { onlyIf: { etagMatches: prior.etag }, range: { offset, length } })
        if (!obj || !('body' in obj) || await digest(new Uint8Array(await obj.arrayBuffer())) !== hash) throw new Error('Destination object conflict')
      }
      job.part++
      return offset + length === file.size
    }
    const bytes = hash ? await view.block(hash) : new Uint8Array(0)
    if (bytes.length !== length) throw new Error('Incomplete snapshot file')
    if (file.size <= partSize) {
      const result = await bucket.put(file.key, bytes, { ...options, onlyIf: { etagDoesNotMatch: '*' }, sha256: hash })
      if (!result || result.size !== file.size) throw new Error('Destination object conflict')
      return true
    }
    const sql = this.storage.sql
    if (!job.upload) {
      if (job.part) throw new Error('Destination object disappeared during replay')
      sql.exec('CREATE TABLE IF NOT EXISTS parts (partNumber INTEGER PRIMARY KEY, etag TEXT); DELETE FROM parts')
      job.upload = (await bucket.createMultipartUpload(file.key, options)).uploadId
      job.part = 0
      this.save(job)
    }
    const upload = bucket.resumeMultipartUpload(file.key, job.upload)
    const part = await upload.uploadPart(job.part + 1, bytes)
    sql.exec('INSERT OR REPLACE INTO parts VALUES (?,?)', part.partNumber, part.etag)
    if (offset + length < file.size) { job.part++; return false }
    const parts = sql.exec<{ partNumber: number; etag: string }>('SELECT * FROM parts ORDER BY partNumber').toArray()
    if (parts.length !== job.part + 1 || await bucket.head(file.key)) throw new Error('Multipart destination conflict')
    if ((await upload.complete(parts)).size !== file.size) throw new Error('Incomplete destination object')
    return true
  }

  private async database(job: Job, view: View) {
    const records = view.snapshot.databases
    const record = job.storeId ? records.find(db => db.storeId === job.storeId) : records[job.databases]
    if (!record || (job.storeId && job.databases)) {
      if (job.storeId && !record) throw new Error('Missing database')
      if (job.marker) {
        if (await this.env.DB.prepare("SELECT id FROM data_stores WHERE storage_key LIKE 'restore:%' LIMIT 1").first()) throw new Error('Pending databases remain')
        job.finishing = true
        this.save(job)
        await this.env.DB.prepare('DELETE FROM server_settings WHERE key=? AND value=?').bind(recoverySetting, job.marker).run()
      }
      if (job.marker && this.env.ZUGOID_RECOVERY) this.storage.kv.put('activated', job.marker)
      job.phase = 'complete'
      return
    }
    if (!job.copy) { job.copy = await this.prepare(record); this.save(job) }
    const { original, revision, target } = job.copy
    const current = await this.current(record)
    if (current !== target) {
      if (current !== original) throw new Error('Database changed during recovery')
      const db = this.db(target)
      const first = await db.progress(record.storeId, target)
      const batch: string[] = []
      let size = 0
      while (batch.length < 12 && size < 4000000) {
        const hash = await view.at(record.content, first + batch.length)
        if (!hash) break
        const bytes = await view.block(hash)
        batch.push(decoder.decode(bytes))
        size += bytes.length
      }
      if (batch.length) {
        job.parts = await db.restore(first, batch, record.storeId, target)
        return
      }
      if (!first) throw new Error('Missing database schema')
      if (!original.startsWith('restore:') && !await this.db(original).fence(revision, record.storeId, original))
        throw new Error('Database changed during recovery')
      const activated = await this.env.DB.prepare('UPDATE data_stores SET storage_key=? WHERE id=? AND storage_key=? AND catalog_revision=? RETURNING id')
        .bind(target, record.storeId, original, record.catalog).first()
      if (!activated) throw new Error('Database changed during recovery')
    }
    job.databases++
    job.copy = undefined
    this.save(job)
    const tables = await this.env.DB.prepare('SELECT table_id FROM data_store_tables WHERE store_id=?').bind(record.storeId).all<{ table_id: string }>()
    for (const table of tables.results) await signalDataChanged(this.env, 'database', table.table_id, table.table_id)
  }
}

const partSize = 8 * 1024 * 1024
