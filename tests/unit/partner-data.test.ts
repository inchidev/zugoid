import { describe, expect, it } from 'vitest'
import { mcpFixture } from '../helpers/outbound-mcp'
import { partnerData, requireDataKey } from '../../server/utils/partner-data'

describe('partner Data records', () => {
  it('scopes a credential to native Data pages and commits only one concurrent writer', async () => {
    const f = mcpFixture()
    try {
      const env = { ...f.env, PARTNER_DATA_KEY: 'x'.repeat(48) }
      expect(() => requireDataKey(env, undefined)).toThrow()
      expect(() => requireDataKey(env, 'Bearer ' + 'y'.repeat(48))).toThrow()
      requireDataKey(env, 'Bearer ' + env.PARTNER_DATA_KEY)
      const key = 'session:sample'
      const value = { text: '<img src=x>&lt;', state: [1, 2] }
      expect(await partnerData(env, { key })).toMatchObject({ revision: 0, value: null })
      await expect(partnerData(env, { key, table: 'other' })).rejects.toMatchObject({ statusCode: 400 })
      const write = { revision: 0, value }
      const pair = await Promise.all([partnerData(env, { key, write }), partnerData(env, { key, write })])
      expect(pair.filter(row => row.saved)).toHaveLength(1)
      expect(await partnerData(env, { key })).toMatchObject({ revision: 1, value })
      expect(await partnerData(env, { key: 'another' })).toMatchObject({ revision: 0, value: null })
      expect(await partnerData(env, { key, write: { ...write, revision: 1 } })).toMatchObject({ saved: true, revision: 2 })
      const item = f.db.prepare('SELECT id,content FROM data_items WHERE title=?').get(key) as { id: string; content: string }
      expect(item.content).not.toContain('<img')
      expect(f.db.prepare('SELECT seq FROM data_store_changes WHERE item_id=?').all(item.id)).toHaveLength(2)
      f.db.prepare("UPDATE data_stores SET storage_key='restore:pending' WHERE id=(SELECT database_id FROM data_items WHERE id=?)").run(item.id)
      await expect(partnerData(env, { key })).rejects.toMatchObject({ statusCode: 409 })
      f.db.prepare("UPDATE data_stores SET storage_key='active' WHERE storage_key='restore:pending'").run()
      f.db.prepare('UPDATE data_items SET deleted_at=? WHERE id=?').run(new Date().toISOString(), item.id)
      await expect(partnerData(env, { key, write })).rejects.toMatchObject({ statusCode: 409 })
    } finally { f.db.close() }
  })
})
