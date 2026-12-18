import { personalDesktop } from '../../../utils/desktop'
import { layout } from '../../../../shared/desktop'

export default defineEventHandler(async event => {
  const { db, key } = await personalDesktop(event)
  const row = await db.prepare('SELECT value, updated_at FROM server_settings WHERE key=?').bind(key).first<{ value: string; updated_at: string }>()
  return row ? { layout: layout.parse(JSON.parse(row.value)), revision: row.updated_at } : { layout: null, revision: null }
})
