import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { expect, it } from 'vitest'
import { IncrementalBackup } from '../../workers/incremental-backup'
import { snapshotSql } from '../../shared/storage-backup'
import { updateStorage } from '../../scripts/update-storage.mjs'
import type { ZugoidEnv } from '../../workers/env'

it('preserves the published 0.3.34 storage contract across installer capability and backup scheduling changes', async () => {
  const release = await updateStorage()
  expect(release.storage).toBe('0a8d76ac830230906ff77aa4d5383f2070edb3cdf2f810c58efbef943228658d')
})

it('copies small SQL rows in fewer pages while restoring large and generated values across alarms', async () => {
  const source = new DatabaseSync(':memory:'), restored = new DatabaseSync(':memory:')
  source.exec('CREATE TABLE items(id INTEGER PRIMARY KEY, text TEXT, computed INT AS (length(text)))')
  const insert = source.prepare('INSERT INTO items(id,text) VALUES(?,?)')
  for (let i = 1; i <= 6010; i++) insert.run(i, i === 129 ? 'é'.repeat(600000) : 'value ' + i)
  let reads = 0
  const db = { withSession: () => ({ prepare(sql: string) {
    let params: SQLInputValue[] = []
    return { bind(...args: SQLInputValue[]) { params = args; reads++; return this }, async all() { return { results: source.prepare(sql).all(...params) } } }
  } }) } as unknown as D1Database
  const cursor = { table: -1, tables: 0, offset: 0, rows: 0 }
  let alarms = 0
  while (cursor.table <= cursor.tables && alarms++ < 10) {
    for await (const sql of snapshotSql(db, new Map(), cursor)) restored.exec(sql)
  }
  expect(cursor.rows).toBe(6010)
  expect(restored.prepare('SELECT * FROM items ORDER BY id').all()).toEqual(source.prepare('SELECT * FROM items ORDER BY id').all())
  expect(reads).toBeLessThan(110)
  expect(alarms).toBeGreaterThan(1)
  source.close()
  restored.close()
})

// Run the real alarm loop against SQLite. Each kv.get returns a persisted copy.
function fixture() {
  const db = new DatabaseSync(':memory:')
  const state = new Map<string, unknown>()
  const storage = {
    sql: { exec(sql: string, ...args: SQLInputValue[]) {
      if (!args.length && sql.includes(';')) return db.exec(sql)
      const rows = db.prepare(sql).all(...args)
      return Object.assign(rows, { toArray: () => rows })
    } },
    kv: { get: (k: string) => structuredClone(state.get(k)), put: (k: string, v: unknown) => state.set(k, structuredClone(v)) },
    transactionSync: (fn: () => void) => fn(), setAlarm: async () => {}, deleteAlarm: async () => {},
  } as unknown as DurableObjectStorage
  const saved = new Map<string, Uint8Array>()
  const activity = { running: 0, peak: 0, fail: false, writes: 0 }
  const env = {
    AUTH_SECRET: 'test', ZUGOID_VERSION: '1.0.0',
    DB: { prepare: () => ({ first: () => ({ id: 'server' }), bind: () => ({ first: () => null }) }) },
    FILES: {
      list: async () => ({ objects: [], truncated: false }),
      head: async (key: string) => ({ key, size: 1, etag: key, uploaded: new Date(0) }),
      get: async (key: string) => ({ body: true, arrayBuffer: async () => new Uint8Array([Number(key)]).buffer }),
    },
    BACKUPS: {
      head: async (key: string) => saved.has(key) ? { size: saved.get(key)!.length } : null,
      put: async (key: string, bytes: Uint8Array) => {
        if (!key.includes('/blocks/')) return
        activity.peak = Math.max(activity.peak, ++activity.running)
        await new Promise(resolve => setTimeout(resolve, 1))
        activity.running--
        if (activity.fail) { activity.fail = false; throw Error('interrupted') }
        activity.writes++
        saved.set(key, bytes)
        return { size: bytes.length }
      },
    },
  } as unknown as ZugoidEnv
  const runner = new IncrementalBackup(storage, env)
  return { runner, db, activity, saved }
}

it('drains failed writes before retrying, keeps dirty keys, and builds indexes in bounded parallel batches', async () => {
  const { runner, db, activity } = fixture()
  await runner.start()
  runner.dirty(['1', '2', '3', '4', '5', '6', '7', '8'])
  const status = runner.status()!
  expect(status.phase).toBe('inventory')
  // Inventory is empty except for the keys journaled above.
  await runner.step()
  activity.fail = true
  await runner.step()
  expect(activity.running).toBe(0)
  expect(activity.peak).toBeGreaterThan(1)
  expect(activity.peak).toBeLessThanOrEqual(4)
  expect(db.prepare('SELECT count(*) AS n FROM dirty').get()?.n).toBeGreaterThan(0)
  await runner.step()
  expect(runner.status()?.phase).toBe('index')
  expect(runner.status()?.added).toBe(8)
  expect(db.prepare('SELECT count(*) AS n FROM objects').get()?.n).toBe(8)
  activity.peak = 0
  await runner.step()
  expect(activity.peak).toBeGreaterThan(1)
  expect(activity.peak).toBeLessThanOrEqual(4)
  expect(db.prepare('SELECT count(*) AS n FROM shards WHERE hash IS NULL').get()?.n).toBe(0)
  db.close()
})

it('isolates progress by request and coalesces identical blocks', async () => {
  const { runner, db, activity } = fixture()
  const update = { scope: 'full' as const, serverId: 'server', requestId: 'current', requestedAt: 'today', sourceVersion: '1.0.0', targetVersion: '1.0.1' }
  await runner.startUpdate(update)
  runner.dirty(['1', '01', '001', '0001'])
  await runner.step()
  expect(runner.progress('current', 'yesterday')).toBeNull()
  expect(runner.progress('other', 'today')).toBeNull()
  expect(runner.progress('current', 'today')).toEqual({ phase: 'files', remaining: 4 })
  await runner.step()
  expect(activity.writes).toBe(1)
  expect(runner.status()?.added).toBe(1)
  expect(runner.progress('current', 'today')).toMatchObject({ phase: 'index' })
  db.close()
})

it('keeps all pages of a large shard in order across alarm boundaries', async () => {
  const { runner, db, saved } = fixture()
  await runner.start()
  await runner.step()
  await runner.step()
  expect(runner.status()?.phase).toBe('index')
  db.exec("INSERT INTO shards VALUES ('00', NULL)")
  const insert = db.prepare("INSERT INTO objects VALUES (?, '00', ?, 0)")
  const keys = Array.from({ length: 2051 }, (_, i) => String(i).padStart(4, '0'))
  for (const key of keys) insert.run(key, JSON.stringify({ key }))
  await runner.step()
  expect(runner.status()?.phase).toBe('index')
  await runner.step()
  expect(runner.status()?.phase).toBe('databases')
  const block = (hash: string) => JSON.parse(new TextDecoder().decode(saved.get('servers/server/incremental/v1/blocks/' + hash)))
  const shard = block(String(db.prepare('SELECT hash FROM shards').get()?.hash))
  expect(shard.tail.flatMap(block).map((row: { key: string }) => row.key)).toEqual(keys)
  db.close()
})
