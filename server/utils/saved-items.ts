import type { SavedItem, SavedTarget } from '../../shared/saved-items'
import type { ZugoidEnv } from '../../workers/env'
import { boardPath, channelPath, documentPath } from '../../shared/paths'
import { fail } from './cf'
import { requireChannelAccessForMember, type ServerMembership } from './channel-access'
import { requireItem } from './item-access'
import { readableMentions } from './member-names'
import { spaceOfResource } from './space-access'
import { getTask } from './task-service'

async function savedResource(env: ZugoidEnv, member: ServerMembership, target: SavedTarget): Promise<NonNullable<SavedItem['resource']>> {
  if (target.kind === 'item') {
    const item = await requireItem(env, member.authorization, target.id)
    return { title: item.title, path: documentPath(item.id), spaceId: item.spaceId }
  }
  if (target.kind === 'task') {
    const task = await getTask(env, member.authorization, target.id)
    const spaceId = task ? await spaceOfResource(env, 'board', task.boardId) : null
    if (!task || task.id !== target.id || !spaceId) fail(404, 'not_found', 'Task not found')
    const path = `${boardPath(task.boardId, Boolean(task.archivedAt))}&task=${encodeURIComponent(task.id)}`
    return { title: task.title, path, spaceId }
  }
  const row = await env.DB.prepare('SELECT channel_id AS channelId, content FROM messages WHERE id=? AND deleted_at IS NULL')
    .bind(target.id).first<{ channelId: string; content: string }>()
  if (!row) fail(404, 'not_found', 'Message not found')
  const access = await requireChannelAccessForMember(env, member, row.channelId)
  if (access.mailPermission || !['text', 'dm', 'thread'].includes(access.channel.type)) fail(404, 'not_found', 'Message not found')
  const [content] = await readableMentions(env, [row.content])
  const { channel } = access
  const thread = channel.type === 'thread' && channel.parentId
  const path = channelPath({ id: thread || channel.id, type: access.accessRootType, participants: access.participants }, thread ? channel.id : undefined)
  const title = content!.replace(/\s+/gu, ' ').trim().slice(0, 160) || 'Message with attachment'
  return { title, path: `${path}?message=${encodeURIComponent(target.id)}`, spaceId: channel.spaceId }
}

export async function listSavedItems(env: ZugoidEnv, member: ServerMembership, page: number) {
  const size = 24
  const rows = (await env.DB.prepare(`SELECT target_type AS kind,target_id AS id,created_at AS savedAt FROM data_bookmarks
    WHERE user_id=? AND target_type IN ('item','message','task') ORDER BY created_at DESC,target_type,target_id
    LIMIT ? OFFSET ?`).bind(member.user.id, size + 1, (page - 1) * size).all<Omit<SavedItem, 'resource'>>()).results
  const items = await Promise.all(rows.slice(0, size).map(async row => {
    let resource: SavedItem['resource']
    try { resource = await savedResource(env, member, row) }
    catch (error) {
      if (!(error instanceof Error && 'statusCode' in error && [403, 404].includes(Number(error.statusCode)))) throw error
      resource = null
    }
    return { ...row, resource }
  }))
  return { items, hasMore: rows.length > size }
}

export async function saveItem(env: ZugoidEnv, member: ServerMembership, target: SavedTarget) {
  await savedResource(env, member, target)
  await env.DB.prepare(`INSERT INTO data_bookmarks(user_id,target_type,target_id,position)
    VALUES (?1,?2,?3,(SELECT COALESCE(MAX(position),0)+1024 FROM data_bookmarks WHERE user_id=?1))
    ON CONFLICT(user_id,target_type,target_id) DO NOTHING`).bind(member.user.id, target.kind, target.id).run()
}

export async function removeSavedItem(env: ZugoidEnv, member: ServerMembership, target: SavedTarget) {
  await env.DB.prepare('DELETE FROM data_bookmarks WHERE user_id=? AND target_type=? AND target_id=?')
    .bind(member.user.id, target.kind, target.id).run()
}
