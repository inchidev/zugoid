import { z } from 'zod'
import { newId, nowIso } from '../../../shared/ids'
import { browserUrl } from '../../../shared/browser'
import { bookmarkSpace } from '../../utils/browser-bookmarks'
import { fail } from '../../utils/cf'
import { parseBody } from '../../utils/validate'

const id = z.string().min(1).max(80)
const name = z.string().trim().min(1).max(100)
const input = z.discriminatedUnion('action', [
  z.object({ action: z.literal('add'), name, url: browserUrl }).strict(),
  z.object({ action: z.literal('edit'), id, name, url: browserUrl }).strict(),
  z.object({ action: z.literal('remove'), id }).strict(),
])

export default defineEventHandler(async event => {
  const { db, spaceId, userId, owner } = await bookmarkSpace(event)
  const body = parseBody(input, await readBody(event))
  if (body.action === 'add') {
    const now = nowIso()
    const result = await db.prepare(`INSERT INTO browser_bookmarks (id, space_id, name, url, created_by, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (space_id, url) DO NOTHING`)
      .bind(newId(), spaceId, body.name, body.url, userId, now, now).run()
    if (!result.meta.changes) fail(409, 'bookmark_exists', 'This address is already bookmarked')
    return { ok: true }
  }
  const bookmark = await db.prepare('SELECT created_by AS createdBy FROM browser_bookmarks WHERE id=? AND space_id=?')
    .bind(body.id, spaceId).first<{ createdBy: string | null }>()
  if (!bookmark) fail(404, 'not_found', 'Bookmark not found')
  if (!owner && bookmark.createdBy !== userId) fail(403, 'forbidden', 'Only the author or Server Owner can change this bookmark')
  if (body.action === 'remove') {
    await db.prepare('DELETE FROM browser_bookmarks WHERE id=? AND space_id=?').bind(body.id, spaceId).run()
  } else {
    const updated = await db.prepare(`UPDATE OR IGNORE browser_bookmarks SET name=?, url=?, updated_at=? WHERE id=? AND space_id=?`)
      .bind(body.name, body.url, nowIso(), body.id, spaceId).run()
    if (!updated.meta.changes) fail(409, 'bookmark_exists', 'This address is already bookmarked')
  }
  return { ok: true }
})
