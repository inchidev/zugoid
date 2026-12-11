import { z } from 'zod'
import { authorize, ServerAction, type AuthorizationContext } from '../../shared/authorization'
import { newId, nowIso } from '../../shared/ids'
import { CanvasNodeColors, CanvasNodeKinds, type CanvasEdgeDTO, type CanvasNodeDTO } from '../../shared/types'
import type { ZugoidEnv } from '../../workers/env'
import { fail } from './cf'
import { loadCanvas, loadCanvasNode, parseCanvasNode, requireCanvas, requireCanvasNode, resolveCanvasNodeMeta } from './data-resources'
import { writeAudit } from './messages'
import { signalDataChanged } from '../../workers/data-events'

export const canvasNodeMetaSchema = z
  .record(z.string(), z.unknown())
  .refine(val => JSON.stringify(val).length <= 120_000, 'Node metadata is too large')

export const createCanvasNodeSchema = z.object({
  kind: z.enum(CanvasNodeKinds).default('note'),
  content: z.string().max(20_000).default(''),
  x: z.number().finite().min(-50_000).max(50_000),
  y: z.number().finite().min(-50_000).max(50_000),
  width: z.number().finite().min(40).max(4000).optional(),
  height: z.number().finite().min(40).max(4000).optional(),
  color: z.enum(CanvasNodeColors).default('neutral'),
  meta: canvasNodeMetaSchema.default({}),
})

export const updateCanvasNodeSchema = z.object({
  content: z.string().max(20_000).optional(),
  x: z.number().finite().min(-50_000).max(50_000).optional(),
  y: z.number().finite().min(-50_000).max(50_000).optional(),
  width: z.number().finite().min(40).max(4000).optional(),
  height: z.number().finite().min(40).max(4000).optional(),
  color: z.enum(CanvasNodeColors).optional(),
  meta: canvasNodeMetaSchema.optional(),
  version: z.number().int().positive(),
}).refine(body => Object.keys(body).some(key => key !== 'version'), 'No changes')

export const createCanvasEdgeSchema = z.object({
  fromNodeId: z.string().min(1),
  toNodeId: z.string().min(1),
  label: z.string().trim().max(120).nullable().optional(),
  sourceHandle: z.string().max(40).nullable().optional(),
  targetHandle: z.string().max(40).nullable().optional(),
}).refine(body => body.fromNodeId !== body.toNodeId, 'Cannot connect a node to itself')

export function defaultCanvasNodeDimensions(kind: (typeof CanvasNodeKinds)[number]): [number, number] {
  switch (kind) {
    case 'image': return [320, 240]
    case 'item': return [280, 120]
    case 'task': return [280, 112]
    case 'database': return [560, 380]
    case 'frame': return [520, 360]
    case 'draw': return [200, 200]
    default: return [240, 152]
  }
}

export async function getCanvas(env: ZugoidEnv, authorization: AuthorizationContext, canvasId: string) {
  authorize(authorization, ServerAction.readDocuments)
  return loadCanvas(env, canvasId, authorization)
}

export async function createCanvasNode(
  env: ZugoidEnv,
  authorization: AuthorizationContext,
  canvasId: string,
  input: z.input<typeof createCanvasNodeSchema>,
): Promise<CanvasNodeDTO> {
  authorize(authorization, ServerAction.writeDocuments)
  const body = createCanvasNodeSchema.parse(input)
  await requireCanvas(env, canvasId, authorization, true)
  const id = newId()
  const now = nowIso()
  const [defaultW, defaultH] = defaultCanvasNodeDimensions(body.kind)
  const width = body.width ?? defaultW
  const height = body.height ?? defaultH
  const { resolved: _resolved, ...cleanMeta } = body.meta
  await env.DB.prepare(
    `INSERT INTO canvas_nodes
     (id, canvas_id, kind, content, x, y, width, height, color, meta_json, version, created_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
  ).bind(id, canvasId, body.kind, body.content, body.x, body.y, width, height, body.color, JSON.stringify(cleanMeta), authorization.principal.id, now, now).run()
  await writeAudit(env, {
    serverId: authorization.serverId,
    actorId: authorization.principal.id,
    action: 'canvas_node.create',
    targetType: 'canvas_node',
    targetId: id,
    meta: { canvasId, kind: body.kind },
    authorization,
  })
  const node = await loadCanvasNode(env, id, authorization)
  if (!node) fail(404, 'not_found', 'Canvas item not found')
  void signalDataChanged(env, 'canvas', canvasId)
  return node
}

export async function updateCanvasNode(
  env: ZugoidEnv,
  authorization: AuthorizationContext,
  nodeId: string,
  input: z.input<typeof updateCanvasNodeSchema>,
): Promise<CanvasNodeDTO> {
  authorize(authorization, ServerAction.writeDocuments)
  const body = updateCanvasNodeSchema.parse(input)
  const node = await requireCanvasNode(env, nodeId, authorization, true)
  if (node.version !== body.version) fail(409, 'stale_canvas_item', 'This canvas item changed elsewhere. Reload and try again.')
  const assignments = ['updated_at = ?', 'version = version + 1']
  const values: Array<string | number> = [nowIso()]
  for (const key of ['content', 'x', 'y', 'width', 'height', 'color'] as const) {
    const value = body[key]
    if (value === undefined) continue
    assignments.push(`${key} = ?`)
    values.push(value)
  }
  if (body.meta !== undefined) {
    const { resolved: _resolved, ...cleanMeta } = body.meta
    assignments.push('meta_json = ?')
    values.push(JSON.stringify(cleanMeta))
  }
  const updated = await env.DB.prepare(
    `UPDATE canvas_nodes SET ${assignments.join(', ')} WHERE id = ? AND version = ?
     RETURNING id, canvas_id as canvasId, kind, content, x, y, width, height, color, meta_json as metaJson, version,
     created_by as createdBy, created_at as createdAt, updated_at as updatedAt`,
  ).bind(...values, nodeId, body.version).first<Omit<CanvasNodeDTO, 'meta'> & { metaJson?: string | null }>()
  if (!updated) fail(409, 'stale_canvas_item', 'This canvas item changed elsewhere. Reload and try again.')
  await writeAudit(env, {
    serverId: authorization.serverId,
    actorId: authorization.principal.id,
    action: 'canvas_node.update',
    targetType: 'canvas_node',
    targetId: nodeId,
    meta: { canvasId: node.canvasId, fields: Object.keys(body).filter(key => key !== 'version') },
    authorization,
  })
  void signalDataChanged(env, 'canvas', node.canvasId)
  return resolveCanvasNodeMeta(env, parseCanvasNode(updated), authorization)
}

export async function deleteCanvasNode(env: ZugoidEnv, authorization: AuthorizationContext, nodeId: string) {
  authorize(authorization, ServerAction.writeDocuments)
  const node = await requireCanvasNode(env, nodeId, authorization, true)
  await env.DB.prepare('DELETE FROM canvas_nodes WHERE id = ?').bind(nodeId).run()
  await writeAudit(env, {
    serverId: authorization.serverId,
    actorId: authorization.principal.id,
    action: 'canvas_node.delete',
    targetType: 'canvas_node',
    targetId: nodeId,
    meta: { canvasId: node.canvasId },
    authorization,
  })
  void signalDataChanged(env, 'canvas', node.canvasId)
  return { deleted: true, id: nodeId, canvasId: node.canvasId }
}

export async function connectCanvasNodes(
  env: ZugoidEnv,
  authorization: AuthorizationContext,
  canvasId: string,
  input: z.input<typeof createCanvasEdgeSchema>,
): Promise<CanvasEdgeDTO> {
  authorize(authorization, ServerAction.writeDocuments)
  const body = createCanvasEdgeSchema.parse(input)
  await requireCanvas(env, canvasId, authorization, true)
  const nodes = await env.DB.prepare('SELECT id FROM canvas_nodes WHERE canvas_id = ? AND id IN (?, ?)')
    .bind(canvasId, body.fromNodeId, body.toNodeId)
    .all<{ id: string }>()
  if ((nodes.results?.length ?? 0) !== 2) fail(400, 'invalid_edge', 'Both nodes must belong to this canvas')
  const id = newId()
  const now = nowIso()
  await env.DB.prepare(
    `INSERT INTO canvas_edges (id, canvas_id, from_node_id, to_node_id, label, source_handle, target_handle, created_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(id, canvasId, body.fromNodeId, body.toNodeId, body.label ?? null, body.sourceHandle ?? null, body.targetHandle ?? null, authorization.principal.id, now).run()
  await writeAudit(env, {
    serverId: authorization.serverId,
    actorId: authorization.principal.id,
    action: 'canvas_edge.create',
    targetType: 'canvas_edge',
    targetId: id,
    meta: { canvasId, fromNodeId: body.fromNodeId, toNodeId: body.toNodeId },
    authorization,
  })
  void signalDataChanged(env, 'canvas', canvasId)
  return {
    id,
    canvasId,
    fromNodeId: body.fromNodeId,
    toNodeId: body.toNodeId,
    label: body.label ?? null,
    sourceHandle: body.sourceHandle ?? null,
    targetHandle: body.targetHandle ?? null,
    createdBy: authorization.principal.id,
    createdAt: now,
  }
}
