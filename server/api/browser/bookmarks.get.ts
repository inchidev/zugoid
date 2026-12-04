import type { BrowserBookmark } from '../../../shared/browser'
import { bookmarkSpace } from '../../utils/browser-bookmarks'

export default defineEventHandler(async (event): Promise<{ bookmarks: BrowserBookmark[] }> => {
  const { db, spaceId, userId, owner } = await bookmarkSpace(event)
  const rows = await db.prepare('SELECT id, name, url, created_by AS createdBy FROM browser_bookmarks WHERE space_id = ? ORDER BY created_at, id')
    .bind(spaceId).all<Omit<BrowserBookmark, 'editable'> & { createdBy: string | null }>()
  return { bookmarks: rows.results.map(({ createdBy, ...bookmark }) => ({ ...bookmark, editable: owner || createdBy === userId })) }
})
