import type { CanvasLayout } from '../../shared/desktop'
import type { z } from 'zod'
import {
  createItemSchema,
  updateItemSchema,
  moveItemSchema,
  type DataItem,
  type DataItemSummary,
  type DataItemDetail,
} from '../../shared/data-items'
import {
  authorize,
  authorizeResource,
  resourceAllowed,
  ServerAction,
  type AuthorizationContext,
} from '../../shared/authorization'
import { creationSpaceId } from '../../shared/spaces'
import { newId, nowIso } from '../../shared/ids'
import { DatabaseStorageTypes, databaseSlots } from '../../shared/database'
import type { ZugoidEnv } from '../../workers/env'
import { ITEM_COLUMNS, authorizeItem, liveItemSql, readableItemSql, requireItem } from './item-access'
import {
  requireDatabase,
  databaseFieldsFor,
  databaseFieldDto,
  loadDatabaseItem,
  loadItemLinks,
  loadLinkedRecords,
} from './database-data'
import { documentInputHtml } from './document-content'
import { visibleDataReference } from './data-references'
import { listItemAttachments } from './item-attachments'
import { writeAudit } from './messages'
import { spaceOfResource } from './space-access'
import { signalDataChanged } from '../../workers/data-events'
import { fail } from './cf'

const MENTION_TAG_RE = /<span\b[^>]*\bdata-type="mention"[^>]*>/giu
const MENTION_ID_RE = /\bdata-id="(item|database|task):([^"]+)"/iu

export function extractMentionTargets(html: string): Array<{ type: 'item' | 'database' | 'task'; id: string }> {
  const seen = new Set<string>()
  const targets: Array<{ type: 'item' | 'database' | 'task'; id: string }> = []
  for (const match of html.matchAll(MENTION_TAG_RE)) {
    const idMatch = match[0].match(MENTION_ID_RE)
    if (!idMatch) continue
    const type = idMatch[1]!.toLowerCase() as 'item' | 'database' | 'task'
    const id = idMatch[2]!.trim()
    if (!id) continue
    const key = `${type}:${id}`
    if (seen.has(key)) continue
    seen.add(key)
    targets.push({ type, id })
    if (targets.length >= 50) break
  }
  return targets
}

async function syncMentionReferences(env: ZugoidEnv, auth: AuthorizationContext, itemId: string, spaceId: string, html: string) {
  const targets = extractMentionTargets(html).filter(t => !(t.type === 'item' && t.id === itemId))
  if (!targets.length) return
  for (const target of targets) {
    try {
      const hit = await visibleDataReference(env, auth, target.type, target.id)
      if (!hit) continue
      if (await spaceOfResource(env, target.type, hit.id) !== spaceId) continue
      await env.DB.prepare(
        `INSERT OR IGNORE INTO data_references(source_type,source_id,target_type,target_id,created_by)
         SELECT 'item',?,?,?,? WHERE (SELECT COUNT(*) FROM data_references WHERE source_type='item' AND source_id=?)<100`,
      ).bind(itemId, target.type, hit.id, auth.principal.id, itemId).run()
    }
    catch {
      // Never block item saves on best-effort backlink sync.
    }
  }
}

export async function listItems(env: ZugoidEnv, auth: AuthorizationContext, parentId?: string): Promise<DataItemSummary[]> {
  const rows = (
    await env.DB.prepare(
      `SELECT ${ITEM_COLUMNS.replace('title,content,', 'title,')} FROM data_items WHERE ${readableItemSql(auth)} ${parentId === undefined ? '' : 'AND parent_id=?'} ORDER BY position,created_at,id`,
    )
      .bind(...(parentId === undefined ? [] : [parentId]))
      .all<DataItemSummary>()
  ).results
  return rows.map(row => ({ ...row, fullWidth: Boolean(row.fullWidth) }))
}
export async function getItem(env: ZugoidEnv, auth: AuthorizationContext, id: string): Promise<DataItemDetail> {
  const item = await requireItem(env, auth, id)
  const [fields, record, children, attachments] = await Promise.all([
    item.databaseId ? databaseFieldsFor(env, item.databaseId) : Promise.resolve([]),
    item.databaseId ? loadDatabaseItem(env, id) : Promise.resolve(null),
    listItems(env, auth, id),
    listItemAttachments(env, id),
  ])
  const links = item.databaseId ? await loadItemLinks(env, [id]) : new Map()
  if (record) for (const field of fields) {
    const ids = record.values[field.id]
    if (field.type !== 'relation' || !Array.isArray(ids)) continue
    if (!links.has(id)) links.set(id, new Map())
    links.get(id)!.set(field.id, ids)
  }
  const linked = item.databaseId
    ? await loadLinkedRecords(env, links, (db) => resourceAllowed(auth, 'databases', db), auth)
    : {}
  return { ...item, linked, fields: fields.map(databaseFieldDto), values: record?.values ?? {}, children, attachments }
}
async function destination(
  env: ZugoidEnv,
  auth: AuthorizationContext,
  spaceId: string,
  parentId: string | null,
  databaseId: string | null,
) {
  if (parentId) {
    const parent = await requireItem(env, auth, parentId, true)
    authorizeItem(auth, parent)
    if (parent.spaceId !== spaceId) fail(404, 'not_found', 'Parent not found')
  }
  if (databaseId) {
    await requireDatabase(env, databaseId, true, auth)
    const db = await env.DB.prepare('SELECT space_id AS spaceId FROM database_definitions WHERE id=?')
      .bind(databaseId)
      .first<{ spaceId: string }>()
    if (db?.spaceId !== spaceId) fail(404, 'not_found', 'Database not found')
    authorize(auth, ServerAction.writeRecords)
    authorizeResource(auth, 'databases', databaseId)
  }
}
export async function createItem(
  env: ZugoidEnv,
  auth: AuthorizationContext,
  input: z.input<typeof createItemSchema>,
  desktop?: CanvasLayout,
): Promise<DataItemDetail> {
  const body = createItemSchema.parse(input)
  const spaceId = creationSpaceId(auth)
  if (!spaceId) fail(403, 'forbidden', 'Choose a Space first')
  // A Canvas takes what creating a resource takes; a page only takes write access.
  if (body.kind === 'canvas') authorize(auth, ServerAction.manageData)
  const databaseId = body.databaseId ?? null,
    parentId = body.parentId ?? null
  await destination(env, auth, spaceId, parentId, databaseId)
  if (!databaseId) {
    authorize(auth, ServerAction.writeDocuments)
    authorizeResource(auth, body.kind === 'canvas' ? 'canvases' : 'documents', '*')
  }
  const id = newId(),
    now = nowIso()
  // The response includes current content; reject missing read grants before committing a write.
  authorizeItem(auth, { id, kind: body.kind, databaseId })
  const content = documentInputHtml(body.content ?? '', body.format)
  const insert = env.DB.prepare(
    `INSERT INTO data_items(id,space_id,kind,parent_id,database_id,title,content,icon,cover,full_width,position,created_by,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,(SELECT COALESCE(MAX(position),0)+1024 FROM data_items WHERE space_id=?),?,?,?)`,
  )
    .bind(
      id,
      spaceId,
      body.kind,
      parentId,
      databaseId,
      body.title ?? 'Untitled',
      content,
      body.icon ?? null,
      body.cover ?? null,
      body.fullWidth ? 1 : 0,
      spaceId,
      auth.principal.id,
      now,
      now,
    )
  if (desktop && body.kind === 'canvas') {
    const frame = env.DB.prepare(`INSERT INTO canvas_nodes
      (id,canvas_id,kind,content,x,y,width,height,meta_json,created_by,created_at,updated_at)
      VALUES(?,?,'frame',?,?,?,?,?,?,?,?,?)`)
    await env.DB.batch([insert, ...desktop.items.map((t, i) => frame.bind(
      newId(), id, 'Window ' + (i + 1), t.x, t.y, t.w, t.h, JSON.stringify({ desktop: { salt: desktop.salt, key: t.key } }),
      auth.principal.id, now, now,
    ))])
  } else await insert.run()
  await syncMentionReferences(env, auth, id, spaceId, content)
  await writeAudit(env, {
    serverId: auth.serverId,
    actorId: auth.principal.id,
    action: 'item.create',
    targetType: 'item',
    targetId: id,
    meta: { kind: body.kind },
    authorization: auth,
  })
  void signalDataChanged(env, body.kind === 'canvas' ? 'canvas' : 'item', id, databaseId)
  return getItem(env, auth, id)
}
export async function updateItem(
  env: ZugoidEnv,
  auth: AuthorizationContext,
  id: string,
  input: z.input<typeof updateItemSchema>,
): Promise<DataItem> {
  const body = updateItemSchema.parse(input)
  await requireItem(env, auth, id, true)
  const assignments = ['version=version+1', 'updated_at=?'],
    values: (string | number | null)[] = [nowIso()]
  for (const key of ['title', 'content', 'icon', 'cover', 'fullWidth'] as const)
    if (body[key] !== undefined) {
      const column = key === 'fullWidth' ? 'full_width' : key
      assignments.push(`${column}=?`)
      values.push(
        key === 'content'
          ? documentInputHtml(body.content!, body.format)
          : key === 'fullWidth'
            ? (body.fullWidth ? 1 : 0)
            : (body[key] ?? null),
      )
    }
  const updated = await env.DB.prepare(
    `UPDATE data_items SET ${assignments.join(',')} WHERE id=? AND version=? AND ${liveItemSql()} RETURNING ${ITEM_COLUMNS}`,
  )
    .bind(...values, id, body.version)
    .first<DataItem>()
  if (!updated) fail(409, 'stale_item', 'This page changed elsewhere. Reload and try again.')
  if (body.content !== undefined) await syncMentionReferences(env, auth, id, updated.spaceId, updated.content)
  await writeAudit(env, {
    serverId: auth.serverId,
    actorId: auth.principal.id,
    action: 'item.update',
    targetType: 'item',
    targetId: id,
    meta: { fields: Object.keys(body).filter((key) => key !== 'version') },
    authorization: auth,
  })
  void signalDataChanged(env, updated.kind === 'canvas' ? 'canvas' : 'item', id, updated.databaseId)
  return { ...updated, fullWidth: Boolean(updated.fullWidth) }
}
export async function moveItem(
  env: ZugoidEnv,
  auth: AuthorizationContext,
  id: string,
  input: z.input<typeof moveItemSchema>,
) {
  const body = moveItemSchema.parse(input)
  authorize(auth, ServerAction.manageData)
  const item = await requireItem(env, auth, id, true)
  const parentId = body.parentId === undefined ? item.parentId : body.parentId
  const databaseId = body.databaseId === undefined ? item.databaseId : body.databaseId
  await destination(env, auth, item.spaceId, parentId, databaseId)
  authorizeItem(auth, { ...item, databaseId })
  if (!databaseId && item.databaseId) {
    authorize(auth, ServerAction.writeDocuments)
    authorizeResource(auth, item.kind === 'canvas' ? 'canvases' : 'documents', '*')
  }
  if (parentId) {
    const cycle = await env.DB.prepare(
      `WITH RECURSIVE descendants(id) AS (SELECT id FROM data_items WHERE id=? UNION SELECT i.id FROM data_items i JOIN descendants d ON i.parent_id=d.id) SELECT id FROM descendants WHERE id=?`,
    )
      .bind(id, parentId)
      .first()
    if (cycle) fail(400, 'item_cycle', 'A page cannot be nested inside itself or its children')
  }
  const changed = databaseId !== item.databaseId
  if (changed && item.databaseId && !body.discardProperties)
    fail(
      409,
      'properties_confirmation',
      'Changing database removes the old property values and relation links. Confirm before moving.',
    )
  const slots = changed ? DatabaseStorageTypes.flatMap((type) => databaseSlots(type)).map((slot) => `${slot}=NULL`) : []
  const mutation = newId()
  const result = await env.DB.batch([
    env.DB.prepare(
      `UPDATE data_items SET parent_id=?,database_id=?,mutation_id=?,version=version+1,updated_at=?${slots.length ? ',' + slots.join(',') : ''} WHERE id=? AND version=? AND ${liveItemSql()} RETURNING id`,
    ).bind(parentId, databaseId, mutation, nowIso(), id, body.version),
    ...(changed
      ? [
          env.DB.prepare(
            'DELETE FROM database_item_links WHERE (item_id=? OR target_item_id=?) AND EXISTS(SELECT 1 FROM data_items WHERE id=? AND mutation_id=?)',
          ).bind(id, id, id, mutation),
        ]
      : []),
  ])
  if (!result[0]?.results.length) fail(409, 'stale_item', 'This page changed elsewhere. Reload and try again.')
  await writeAudit(env, {
    serverId: auth.serverId,
    actorId: auth.principal.id,
    action: 'item.move',
    targetType: 'item',
    targetId: id,
    meta: { parentId, databaseId },
    authorization: auth,
  })
  void signalDataChanged(env, item.kind === 'canvas' ? 'canvas' : 'item', id, databaseId ?? item.databaseId)
  return getItem(env, auth, id)
}
