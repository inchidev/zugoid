import { z } from 'zod'
import { layout } from '../../../../shared/desktop'
import { personalDesktop } from '../../../utils/desktop'
import { fail } from '../../../utils/cf'
import { parseBody } from '../../../utils/validate'

const schema = z.object({ revision: z.string().datetime().nullable(), layout }).strict()

export default defineEventHandler(async event => {
  const { db, key } = await personalDesktop(event)
  const body = parseBody(schema, await readBody(event))
  const revision = new Date(Math.max(Date.now(), body.revision ? Date.parse(body.revision) + 1 : 0)).toISOString()
  const value = JSON.stringify(body.layout)
  const saved = body.revision
    ? await db.prepare('UPDATE server_settings SET value=?, updated_at=? WHERE key=? AND updated_at=? RETURNING key')
        .bind(value, revision, key, body.revision).first()
    : await db.prepare('INSERT INTO server_settings(key,value,updated_at) VALUES(?,?,?) ON CONFLICT DO NOTHING RETURNING key')
        .bind(key, value, revision).first()
  if (!saved) fail(409, 'stale_desktop', 'Desktop changed on another device. Reload to open that version.')
  return { revision }
})
