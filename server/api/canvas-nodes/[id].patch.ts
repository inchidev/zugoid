import { getServerId } from '../../../shared/server-id'
import { z } from 'zod'
import { nowIso } from '../../../shared/ids'
import { Permission } from '../../../shared/permissions'
import { CanvasNodeColors } from '../../../shared/types'
import { cf, fail } from '../../utils/cf'
import { parseCanvasNode, requireCanvasNode, resolveCanvasNodeMeta } from '../../utils/data-resources'
import { requireMember } from '../../utils/guards'
import { writeAudit } from '../../utils/messages'
import { parseBody } from '../../utils/validate'
import { scheduleDataChanged } from '../../../workers/data-events'

const bodySchema = z.object({
  content: z.string().max(20_000).optional(),
  x: z.number().finite().min(-50_000).max(50_000).optional(),
  y: z.number().finite().min(-50_000).max(50_000).optional(),
  width: z.number().finite().min(40).max(4000).optional(),
  height: z.number().finite().min(40).max(4000).optional(),
  color: z.enum(CanvasNodeColors).optional(),
  meta: z.record(z.string(), z.unknown()).refine(val => JSON.stringify(val).length <= 120_000, 'Node metadata is too large').optional(),
  version: z.number().int().positive(),
}).refine(body => Object.keys(body).some(key => key !== 'version'), 'No changes')

export default defineEventHandler(async (event) => {
  const serverId = await getServerId(cf(event).env.DB)
  const actor = await requireMember(event, serverId, Permission.writeData)
  const id = getRouterParam(event, 'id')!
  const body = parseBody(bodySchema, await readBody(event))
  const { env, waitUntil } = cf(event)
  const node = await requireCanvasNode(env, id, actor.authorization, true)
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
  ).bind(...values, id, body.version).first<Omit<import('../../../shared/types').CanvasNodeDTO, 'meta'> & { metaJson?: string | null }>()
  if (!updated) fail(409, 'stale_canvas_item', 'This canvas item changed elsewhere. Reload and try again.')
  await writeAudit(env, { serverId, actorId: actor.user.id, action: 'canvas_node.update', targetType: 'canvas_node', targetId: id, meta: { canvasId: node.canvasId, fields: Object.keys(body).filter(key => key !== 'version') } })
  scheduleDataChanged(env, waitUntil, 'canvas', node.canvasId)
  return { node: await resolveCanvasNodeMeta(env, parseCanvasNode(updated), actor.authorization) }
})
