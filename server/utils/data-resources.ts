import type { StoreRpc } from '../../shared/data-store'
import { storeIdSql } from './data-store'
import type { CanvasDTO, CanvasEdgeDTO, CanvasNodeDTO, CanvasNodeMeta, CanvasSummaryDTO, DataBookmarkDTO, DataResourcesDTO, DatabaseSummaryDTO, DatabaseViewSummaryDTO, DocumentSummaryDTO } from '../../shared/types'
import { itemPath } from '../../shared/data-items'
import { boardPath, databasePath } from '../../shared/paths'
import { resourceAllowed, type AuthorizationContext } from '../../shared/authorization'
import { spaceResourceDenied } from '../../shared/spaces'
import type { ZugoidEnv } from '../../workers/env'
import { asRpc, fail } from './cf'
import { requireDatabase } from './database-data'
import { ITEM_COLUMNS, requireItem, liveItemSql, readableItemSql } from './item-access'
import { getTask } from './task-service'

type CanvasRow = Omit<CanvasDTO, 'nodes' | 'edges'>

/** `spaces` is an inline list from `spaceSql`, or `spaceSqlList` for one chosen Space. */
export async function loadDataResources(env: ZugoidEnv, userId?: string, spaces?: string, authorization?: AuthorizationContext): Promise<DataResourcesDTO> {
  const visible = readableItemSql(authorization)
  const inSpaces = spaces ? `WHERE space_id IN (${spaces})` : ''
  const andInSpaces = spaces ? `AND space_id IN (${spaces})` : ''
  const [databasesResult, viewsResult, documentsResult, canvasesResult, bookmarksResult] = await Promise.all([
    env.DB.prepare(
      `SELECT id, name, ${storeIdSql} AS storeId, (SELECT storage_key FROM data_stores WHERE id=${storeIdSql}) AS storageKey, archived_at as archivedAt,
       COALESCE((SELECT root_count FROM data_store_tables WHERE table_id=database_definitions.id),
         (SELECT COUNT(*) FROM data_items WHERE database_id=database_definitions.id AND deleted_at IS NULL AND parent_id IS NULL))
       + (SELECT COUNT(*) FROM data_items WHERE database_id=database_definitions.id AND parent_id IS NOT NULL AND ${visible}) as itemCount
       FROM database_definitions WHERE deleted_at IS NULL ${andInSpaces} ORDER BY position, created_at`,
    ).all<DatabaseSummaryDTO & { storageKey: string | null }>(),
    env.DB.prepare(
      `SELECT id, database_id as databaseId, name, layout, position
       FROM database_views WHERE deleted_at IS NULL ${spaces ? `AND database_id IN (SELECT id FROM database_definitions ${inSpaces})` : ''} ORDER BY database_id, position, created_at`,
    ).all<DatabaseViewSummaryDTO>(),
    env.DB.prepare(
      `SELECT id, title, position, version, created_by as createdBy,
       created_at as createdAt, updated_at as updatedAt FROM data_items WHERE kind='page' AND database_id IS NULL AND ${visible} ${andInSpaces} ORDER BY position, created_at`,
    ).all<DocumentSummaryDTO>(),
    env.DB.prepare(
      `SELECT id, title, position, version, created_by as createdBy,
       created_at as createdAt, updated_at as updatedAt,
       (SELECT COUNT(*) FROM canvas_nodes WHERE canvas_id = data_items.id) as nodeCount
       FROM data_items WHERE kind='canvas' AND database_id IS NULL AND ${visible} ${andInSpaces} ORDER BY position, created_at`,
    ).all<CanvasSummaryDTO>(),
    userId
      ? env.DB.prepare(
          `SELECT target_type as targetType, target_id as targetId, position, created_at as createdAt
           FROM data_bookmarks WHERE user_id = ? AND target_type IN ('item','database_view') ORDER BY position, created_at`,
        ).bind(userId).all<DataBookmarkDTO>()
      : Promise.resolve({ results: [] as DataBookmarkDTO[] }),
  ])
  const views = viewsResult.results ?? []
  const counts = new Map<string, number>()
  if (env.DATA_DO) {
    const groups = new Set<string>()
    for (const table of databasesResult.results) {
      if (!table.storageKey || table.storageKey.startsWith('restore:')) continue
      if (!authorization || resourceAllowed(authorization, 'databases', table.id)) groups.add(table.storageKey)
    }
    for (const key of groups) {
      const db = asRpc<StoreRpc>(env.DATA_DO.getByName(key))
      for (const [tableId, count] of Object.entries(await db.counts())) counts.set(tableId, count)
    }
  }
  const items = (await env.DB.prepare(`SELECT ${ITEM_COLUMNS.replace('title,content,','title,')} FROM data_items WHERE
    id IN (SELECT id FROM data_items WHERE database_id IS NULL
      UNION SELECT id FROM data_items WHERE parent_id IS NOT NULL
      UNION SELECT target_id FROM data_bookmarks WHERE target_type='item')
    AND ${visible} ${andInSpaces} ORDER BY position,created_at,id`).all<import('../../shared/data-items').DataItemSummary>()).results.map(item => ({ ...item, fullWidth: Boolean(item.fullWidth) }))
  return {
    items,
    databases: (databasesResult.results ?? []).map(({ storageKey: _key, ...database }) => ({
      ...database,
      itemCount: database.itemCount + (counts.get(database.id) ?? 0),
      views: views.filter(view => view.databaseId === database.id),
    })),
    documents: documentsResult.results ?? [],
    canvases: canvasesResult.results ?? [],
    bookmarks: bookmarksResult.results ?? [],
  }
}

export async function requireCanvas(env: ZugoidEnv, id: string, authorization?: AuthorizationContext, writable = false): Promise<CanvasRow> {
  const item = authorization ? await requireItem(env, authorization, id, writable) : await env.DB.prepare(`SELECT id,title,kind,position,version,created_by AS createdBy,created_at AS createdAt,updated_at AS updatedAt FROM data_items WHERE id=? AND ${liveItemSql()}`).bind(id).first<CanvasRow & {kind: string}>()
  if (!item || item.kind !== 'canvas') fail(404, 'not_found', 'Canvas not found')
  return item
}

type StoredCanvasNodeRow = Omit<CanvasNodeDTO, 'meta'> & { metaJson?: string | null }

export function parseCanvasNode(row: StoredCanvasNodeRow): CanvasNodeDTO {
  let meta: CanvasNodeMeta = {}
  if (row.metaJson) {
    try {
      const parsed = JSON.parse(row.metaJson) as unknown
      if (parsed && typeof parsed === 'object') meta = parsed as CanvasNodeMeta
    }
    catch {
      meta = {}
    }
  }
  const { metaJson: _metaJson, ...node } = row
  return { ...node, meta }
}

export async function resolveCanvasNodeMeta(env: ZugoidEnv, node: CanvasNodeDTO, authorization?: AuthorizationContext): Promise<CanvasNodeDTO> {
  if (!authorization) return node
  if (node.kind === 'item' && node.meta.targetItemId) {
    try {
      const target = await requireItem(env, authorization, node.meta.targetItemId, false)
      return {
        ...node,
        meta: {
          ...node.meta,
          resolved: {
            title: target.title || 'Untitled',
            subtitle: target.kind === 'canvas' ? 'Canvas' : target.databaseId ? 'Database record' : 'Page',
            icon: target.icon,
            cover: target.cover,
            kind: target.kind,
            path: itemPath(target.id),
          },
        },
      }
    }
    catch {
      return { ...node, meta: { ...node.meta, resolved: null } }
    }
  }
  if (node.kind === 'task' && node.meta.targetTaskId) {
    try {
      const task = await getTask(env, authorization, node.meta.targetTaskId)
      if (!task) return { ...node, meta: { ...node.meta, resolved: null } }
      return {
        ...node,
        meta: {
          ...node.meta,
          resolved: {
            title: `#${task.number} ${task.title}`,
            subtitle: 'Task',
            status: task.status,
            kind: 'task',
            path: `${boardPath(task.boardId)}&task=${encodeURIComponent(task.id)}`,
          },
        },
      }
    }
    catch {
      return { ...node, meta: { ...node.meta, resolved: null } }
    }
  }
  if (node.kind === 'database' && node.meta.targetDatabaseId) {
    try {
      const db = await requireDatabase(env, node.meta.targetDatabaseId, false, authorization)
      const viewRow = node.meta.targetViewId
        ? await env.DB.prepare('SELECT id, name FROM database_views WHERE id = ? AND database_id = ? AND deleted_at IS NULL')
            .bind(node.meta.targetViewId, db.id).first<{ id: string; name: string }>()
        : await env.DB.prepare('SELECT id, name FROM database_views WHERE database_id = ? AND deleted_at IS NULL ORDER BY position, created_at LIMIT 1')
            .bind(db.id).first<{ id: string; name: string }>()
      const viewId = viewRow?.id ?? `default:${db.id}`
      return {
        ...node,
        meta: {
          ...node.meta,
          resolved: {
            title: db.name,
            subtitle: viewRow?.name || 'Database',
            kind: 'database',
            databaseId: db.id,
            viewId,
            path: databasePath(db.id, false, viewId),
          },
        },
      }
    }
    catch {
      return { ...node, meta: { ...node.meta, resolved: null } }
    }
  }
  return node
}

export async function loadCanvas(env: ZugoidEnv, id: string, authorization?: AuthorizationContext): Promise<CanvasDTO> {
  const canvas = await requireCanvas(env, id, authorization)
  const [nodesResult, edgesResult] = await Promise.all([
    env.DB.prepare(
      `SELECT id, canvas_id as canvasId, kind, content, x, y, width, height, color, meta_json as metaJson, version,
       created_by as createdBy, created_at as createdAt, updated_at as updatedAt
       FROM canvas_nodes WHERE canvas_id = ? ORDER BY created_at`,
    ).bind(id).all<StoredCanvasNodeRow>(),
    env.DB.prepare(
      `SELECT id, canvas_id as canvasId, from_node_id as fromNodeId, to_node_id as toNodeId,
       label, source_handle as sourceHandle, target_handle as targetHandle,
       created_by as createdBy, created_at as createdAt
       FROM canvas_edges WHERE canvas_id = ? ORDER BY created_at`,
    ).bind(id).all<CanvasEdgeDTO>(),
  ])
  const parsedNodes = (nodesResult.results ?? []).map(parseCanvasNode)
  const nodes = await Promise.all(parsedNodes.map(node => resolveCanvasNodeMeta(env, node, authorization)))
  return { ...canvas, nodes, edges: edgesResult.results ?? [] }
}

export async function requireCanvasNode(env: ZugoidEnv, id: string, authorization?: AuthorizationContext, writable = false): Promise<CanvasNodeDTO> {
  const row = await env.DB.prepare(
    `SELECT id, canvas_id as canvasId, kind, content, x, y, width, height, color, meta_json as metaJson, version,
     created_by as createdBy, created_at as createdAt, updated_at as updatedAt
     FROM canvas_nodes WHERE id = ?`,
  ).bind(id).first<StoredCanvasNodeRow>()
  if (!row || (authorization && spaceResourceDenied(authorization, 'canvases', row.canvasId))) fail(404, 'not_found', 'Canvas item not found')
  await requireCanvas(env, row.canvasId, authorization, writable)
  return resolveCanvasNodeMeta(env, parseCanvasNode(row), authorization)
}

export async function loadCanvasNode(env: ZugoidEnv, id: string, authorization?: AuthorizationContext): Promise<CanvasNodeDTO | null> {
  const row = await env.DB.prepare(
    `SELECT id, canvas_id as canvasId, kind, content, x, y, width, height, color, meta_json as metaJson, version,
     created_by as createdBy, created_at as createdAt, updated_at as updatedAt
     FROM canvas_nodes WHERE id = ?`,
  ).bind(id).first<StoredCanvasNodeRow>()
  if (!row) return null
  return resolveCanvasNodeMeta(env, parseCanvasNode(row), authorization)
}
