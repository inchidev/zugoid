import { DurableObject } from 'cloudflare:workers'
import type { RowBatch, RowUpdate, StoreChange, StoreField, StoreQuery } from '../shared/data-store'
import type { ZugoidEnv } from './env'
import { DataSqlite } from './data-sqlite'

type RecoveryCopy = { storeId: string; key: string; expires: number }
const retention = 7 * 24 * 60 * 60 * 1000

export class DataDurableObject extends DurableObject<ZugoidEnv> {
  private get db() { return new DataSqlite(this.ctx.storage) }
  sync(id: string, fields: StoreField[], changes: StoreChange[], seed?: string) { return this.db.sync(id, fields, changes, seed) }
  query(id: string, queries: StoreQuery[]) { return this.db.query(id, queries) }
  drop(id: string, fieldId?: string) { return this.db.drop(id, fieldId) }
  append(id: string, batch: RowBatch) { return this.db.append(id, batch) }
  edit(id: string, patch: RowUpdate) { return this.db.edit(id, patch) }
  transition(id: string, row: string, version: number, action: 'attach' | 'trash' | 'restore' | 'purge', now: string) {
    return this.db.transition(id, row, version, action, now)
  }
  counts() { return this.db.counts() }
  snapshot() { return this.db.snapshot() }
  chunk(revision: number, id: string, after: string) { return this.db.chunk(revision, id, after) }
  revision() { return this.db.snapshot().revision }

  private async retain(storeId: string, key: string) {
    const prior = this.ctx.storage.kv.get<RecoveryCopy>('recovery')
    if (prior && prior.expires > Date.now() + retention / 2) return
    const expires = Date.now() + retention
    this.ctx.storage.kv.put('recovery', { storeId, key, expires })
    await this.ctx.storage.setAlarm(expires)
  }
  async progress(storeId: string, key: string) {
    if (this.db.progress()) await this.retain(storeId, key)
    return this.db.progress()
  }
  async fence(revision: number, storeId: string, key: string) {
    await this.retain(storeId, key)
    return this.db.fence(revision)
  }
  async restore(first: number, payloads: string[], storeId: string, key: string) {
    await this.retain(storeId, key)
    return this.db.restore(first, payloads)
  }

  // Only abandoned imports and retired copies are eligible. Never infer that a
  // missing or unreachable catalog means the data can be deleted.
  override async alarm() {
    const copy = this.ctx.storage.kv.get<RecoveryCopy>('recovery')
    if (!copy || copy.expires > Date.now()) return
    if (this.env.DATA_DO?.idFromName(copy.key).toString() !== this.ctx.id.toString()) return
    const current = await this.env.DB.withSession('first-primary').prepare('SELECT storage_key FROM data_stores WHERE id=?')
      .bind(copy.storeId).first<{ storage_key: string }>()
    if (!current || this.ctx.storage.kv.get<RecoveryCopy>('recovery')?.expires !== copy.expires) return
    if (current.storage_key === copy.key) {
      this.ctx.storage.kv.delete('recovery')
      return
    }
    await this.ctx.storage.deleteAll()
  }
}
