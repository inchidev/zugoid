import { once } from 'node:events'
import { Worker } from 'node:worker_threads'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { INIT_SQL } from '../../server/utils/db'
import { dataEnv } from '../helpers/data-env'
import { createTable } from '../../server/utils/table-service'
import { bulkCreateRecords } from '../../server/utils/data-transfer'
import { loadDatabasePage } from '../../server/utils/database-views'
import { ALL_PERMISSIONS } from '../../shared/permissions'
import type { AuthorizationContext } from '../../shared/authorization'
import type { ZugoidEnv } from '../../workers/env'

const size = Number(process.env.ZUGOID_CATALOG_ROWS ?? 2000)

it('imports model cards on disk without increasing the Server database', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'zugoid-volume-'))
  const file = join(folder, 'models.sqlite')
  const corePath = join(folder, 'core.sqlite')
  let chat: Worker | undefined
  const core = new DatabaseSync(corePath)
  const storage = new DatabaseSync(file)
  try {
    storage.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA cache_size=-65536')
    core.exec(INIT_SQL)
    const actor = crypto.randomUUID()
    const serverId = crypto.randomUUID()
    core.exec(`INSERT INTO roles(id,key,name,permissions_bitmask) VALUES('owner','owner','Owner',${ALL_PERMISSIONS});
      INSERT INTO users(id,display_name,status,role_id,joined_at) VALUES('${actor}','Owner','active','owner','2026-11-03');
      INSERT INTO server_identity(singleton,id) VALUES(1,'${serverId}');
      INSERT INTO server(id,name,owner_id) VALUES('${serverId}','Test','${actor}');`)
    const auth: AuthorizationContext = { serverId, principal: { id: actor, kind: 'human', roleId: 'owner', roleName: 'Owner', permissions: ALL_PERMISSIONS, isOwner: true }, credential: { kind: 'session' } }
    const env = dataEnv(core, storage) as ZugoidEnv
    const table = await createTable(env, auth, { name: 'Models', fields: [
      { name: 'Triangles', type: 'number' }, { name: 'Format', type: 'text' }, { name: 'Object key', type: 'text' },
    ] })
    const [triangles, format, key] = table.fields.map(f => f.id) as [string, string, string]
    if (process.env.ZUGOID_CHAT_LOAD === '1') {
      core.exec("PRAGMA journal_mode=WAL; INSERT INTO channels(id,name,type) VALUES('general','General','text')")
      chat = new Worker(new URL('../helpers/chat-volume.mjs', import.meta.url), { workerData: { core: corePath, actor } })
      await once(chat, 'message')
    }
    const baseline = core.prepare('SELECT total_changes() AS writes, page_count FROM pragma_page_count').get()
    let queries = 0
    let maxCoreQueries = 0
    const prepare = env.DB.prepare.bind(env.DB)
    env.DB.prepare = sql => { queries++; return prepare(sql) }
    const start = performance.now()
    const report = (rows: number) => ({ rows, seconds: Math.round((performance.now() - start) / 10) / 100, bytes: statSync(file).size })
    for (let offset = 0; offset < size; offset += 1000) {
      const rows = Array.from({ length: Math.min(size - offset, 1000) }, (_, i) => {
        const n = String(offset + i).padStart(8, '0')
        return { title: 'Model ' + n, values: { [triangles]: (offset + i) % 100000, [format]: 'glb', [key]: 'models/' + n + '.glb' } }
      })
      const input = { databaseId: table.id, batchId: String(offset), rows, preview: false }
      queries = 0
      const result = await bulkCreateRecords(env, auth, input)
      maxCoreQueries = Math.max(queries, maxCoreQueries)
      if (!offset) {
        expect(await bulkCreateRecords(env, auth, input)).toEqual(result)
        await expect(bulkCreateRecords(env, auth, { ...input, rows: [{ title: 'Different' }] })).rejects.toMatchObject({ statusCode: 409 })
      }
      if ((offset + 1000) % 500000 === 0) console.log(report(offset + 1000))
    }
    storage.exec('PRAGMA wal_checkpoint(TRUNCATE)')
    const elapsed = report(size)
    const loadStart = performance.now()
    const page = await loadDatabasePage(env, table.id, { page: 1, pageSize: 50, authorization: auth })
    const firstPageMs = Math.round(performance.now() - loadStart)
    expect(page.total).toBe(size)
    expect(page.items[0]?.title).toBe('Model 00000000')
    const sqlTable = storage.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name LIKE 't_%'").get()!.name
    expect(storage.prepare(`SELECT count(*) AS n FROM "${sqlTable}"`).get()?.n).toBe(size)
    const after = core.prepare('SELECT total_changes() AS writes, page_count FROM pragma_page_count').get()
    if (chat) {
      const result = once(chat, 'message')
      chat.postMessage('stop')
      const [stats] = await result
      console.log({ chat: stats })
      expect(core.prepare('SELECT COUNT(*) AS n FROM messages').get()?.n).toBe(stats.messages)
      expect(after?.writes).toBe(baseline?.writes)
    } else expect(after).toEqual(baseline)
    expect(core.prepare('SELECT count(*) AS n FROM data_items').get()?.n).toBe(0)
    // One table/schema lookup per batch is fine. A lookup per card is a regression.
    expect(maxCoreQueries).toBeLessThanOrEqual(12)
    console.log({ ...elapsed, maxCoreQueries, firstPageMs, baseline, after })
  } finally {
    storage.close()
    await chat?.terminate()
    core.close()
    rmSync(folder, { recursive: true, force: true })
  }
}, 1800000)
