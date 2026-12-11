import { z } from 'zod'
import { getServerId } from '../../../shared/server-id'
import { Permission } from '../../../shared/permissions'
import { cf, fail } from '../../utils/cf'
import { requireCanvas } from '../../utils/data-resources'
import { requireMember } from '../../utils/guards'
import { writeAudit } from '../../utils/messages'
import { parseBody } from '../../utils/validate'
import { scheduleDataChanged } from '../../../workers/data-events'
import type { CanvasEdgeDTO } from '../../../shared/types'

const bodySchema = z.object({
  label: z.string().trim().max(120).nullable(),
})

export default defineEventHandler(async (event) => {
  const serverId = await getServerId(cf(event).env.DB)
  const actor = await requireMember(event, serverId, Permission.writeData)
  const id = getRouterParam(event, 'id')!
  const body = parseBody(bodySchema, await readBody(event))
  const { env, waitUntil } = cf(event)
  const edge = await env.DB.prepare(
    'SELECT id, canvas_id as canvasId FROM canvas_edges WHERE id = ?',
  ).bind(id).first<{ id: string; canvasId: string }>()
  if (!edge) fail(404, 'not_found', 'Canvas connection not found')
  await requireCanvas(env, edge.canvasId, actor.authorization, true)
  const updated = await env.DB.prepare(
    `UPDATE canvas_edges SET label = ? WHERE id = ?
     RETURNING id, canvas_id as canvasId, from_node_id as fromNodeId, to_node_id as toNodeId,
     label, source_handle as sourceHandle, target_handle as targetHandle, created_by as createdBy, created_at as createdAt`,
  ).bind(body.label || null, id).first<CanvasEdgeDTO>()
  await writeAudit(env, { serverId, actorId: actor.user.id, action: 'canvas_edge.update', targetType: 'canvas_edge', targetId: id, meta: { canvasId: edge.canvasId } })
  scheduleDataChanged(env, waitUntil, 'canvas', edge.canvasId)
  return { edge: updated }
})
