import { Miniflare, convertV4MiniflareOptions } from 'miniflare'
import { it, expect } from 'vitest'
import { snapshotSql } from '../../shared/storage-backup'

it('exports wide tables within D1 expression and column limits, including a counter name collision', async () => {
  const mf = new Miniflare(convertV4MiniflareOptions({ modules: true, script: 'export default {}', d1Databases: ['DB'], compatibilityDate: '2026-09-26' }))
  try {
    const db = await mf.getD1Database('DB')
    for (const width of [99, 100]) {
      const columns = Array.from({ length: width - 1 }, (_, i) => 'c' + i + ' TEXT').join(',')
      await db.prepare(`CREATE TABLE sample${width} (__snapshot_bytes INTEGER, ${columns})`).run()
      await db.prepare(`INSERT INTO sample${width} (__snapshot_bytes, c1) VALUES (999999, 'value${width}')`).run()
    }
    let all = ''
    const cursor = { table: -1, offset: 0, rows: 0, tables: 0 }
    for await (const sql of snapshotSql(db as unknown as D1Database, new Map(), cursor)) all += sql
    expect(all).toContain("'value99'")
    expect(all).toContain("'value100'")
    expect(cursor.rows).toBe(2)
  } finally { await mf.dispose() }
})
