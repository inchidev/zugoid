import { getServerId } from '../../../../shared/server-id'
import { z } from 'zod'
import { newId, nowIso } from '../../../../shared/ids'
import { Permission } from '../../../../shared/permissions'
import { cf, fail } from '../../../utils/cf'
import { requireCanvas, requireCanvasNode } from '../../../utils/data-resources'
import { requireMember } from '../../../utils/guards'
import { writeAudit } from '../../../utils/messages'
import { parseBody } from '../../../utils/validate'
import { scheduleDataChanged } from '../../../../workers/data-events'

const handleSchema = z.enum(['top', 'right', 'bottom', 'left']).nullable().optional()

const bodySchema = z.object({
  fromNodeId: z.string().min(8),
  toNodeId: z.string().min(8),
  label: z.string().trim().max(120).nullable().optional(),
  sourceHandle: handleSchema,
  targetHandle: handleSchema,
}).refine(body => body.fromNodeId !== body.toNodeId, 'Choose two different canvas items')

export default defineEventHandler(async (event) => {
  const serverId = await getServerId(cf(event).env.DB)
  const actor = await requireMember(event, serverId, Permission.writeData)
  const canvasId = getRouterParam(event, 'id')!
  const body = parseBody(bodySchema, await readBody(event))
  const { env, waitUntil } = cf(event)
  await requireCanvas(env, canvasId, actor.authorization, true)
  const [from, to] = await Promise.all([requireCanvasNode(env, body.fromNodeId, actor.authorization, true), requireCanvasNode(env, body.toNodeId, actor.authorization, true)])
  if (from.canvasId !== canvasId || to.canvasId !== canvasId) fail(400, 'bad_request', 'Canvas items must belong to this canvas')
  const duplicate = await env.DB.prepare(
    `SELECT id FROM canvas_edges WHERE canvas_id = ? AND
     ((from_node_id = ? AND to_node_id = ?) OR (from_node_id = ? AND to_node_id = ?)) LIMIT 1`,
  ).bind(canvasId, from.id, to.id, to.id, from.id).first()
  if (duplicate) fail(409, 'duplicate_edge', 'These canvas items are already connected')
  const id = newId()
  const createdAt = nowIso()
  await env.DB.prepare(
    'INSERT INTO canvas_edges (id, canvas_id, from_node_id, to_node_id, label, source_handle, target_handle, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
  ).bind(id, canvasId, from.id, to.id, body.label ?? null, body.sourceHandle ?? null, body.targetHandle ?? null, actor.user.id, createdAt).run()
  await writeAudit(env, { serverId, actorId: actor.user.id, action: 'canvas_edge.create', targetType: 'canvas_edge', targetId: id, meta: { canvasId, fromNodeId: from.id, toNodeId: to.id } })
  scheduleDataChanged(env, waitUntil, 'canvas', canvasId)
  return {
    edge: {
      id, canvasId, fromNodeId: from.id, toNodeId: to.id,
      label: body.label ?? null, sourceHandle: body.sourceHandle ?? null, targetHandle: body.targetHandle ?? null,
      createdBy: actor.user.id, createdAt,
    },
  }
})
