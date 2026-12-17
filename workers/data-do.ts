import { DurableObject } from 'cloudflare:workers'
import type { RowBatch, RowUpdate, StoreChange, StoreField, StoreQuery } from '../shared/data-store'
import { DataSqlite } from './data-sqlite'

export class DataDurableObject extends DurableObject {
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
  restore(part: number, payload: string) { return this.db.restore(part, payload) }
}
