import { getServerId } from '../../../../shared/server-id'
import { z } from 'zod'
import { newId, nowIso } from '../../../../shared/ids'
import { Permission } from '../../../../shared/permissions'
import { CanvasNodeColors, CanvasNodeKinds } from '../../../../shared/types'
import { cf } from '../../../utils/cf'
import { loadCanvasNode, requireCanvas } from '../../../utils/data-resources'
import { requireMember } from '../../../utils/guards'
import { writeAudit } from '../../../utils/messages'
import { parseBody } from '../../../utils/validate'
import { scheduleDataChanged } from '../../../../workers/data-events'

const metaSchema = z.record(z.string(), z.unknown()).refine(val => JSON.stringify(val).length <= 120_000, 'Node metadata is too large').default({})

const bodySchema = z.object({
  kind: z.enum(CanvasNodeKinds).default('note'),
  content: z.string().max(20_000).default(''),
  x: z.number().finite().min(-50_000).max(50_000),
  y: z.number().finite().min(-50_000).max(50_000),
  width: z.number().finite().min(40).max(4000).optional(),
  height: z.number().finite().min(40).max(4000).optional(),
  color: z.enum(CanvasNodeColors).default('neutral'),
  meta: metaSchema,
})

function defaultDimensions(kind: (typeof CanvasNodeKinds)[number]): [number, number] {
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

export default defineEventHandler(async (event) => {
  const serverId = await getServerId(cf(event).env.DB)
  const actor = await requireMember(event, serverId, Permission.writeData)
  const canvasId = getRouterParam(event, 'id')!
  const body = parseBody(bodySchema, await readBody(event))
  const { env, waitUntil } = cf(event)
  await requireCanvas(env, canvasId, actor.authorization, true)
  const id = newId()
  const now = nowIso()
  const [defaultW, defaultH] = defaultDimensions(body.kind)
  const width = body.width ?? defaultW
  const height = body.height ?? defaultH
  const { resolved: _resolved, ...cleanMeta } = body.meta
  await env.DB.prepare(
    `INSERT INTO canvas_nodes
     (id, canvas_id, kind, content, x, y, width, height, color, meta_json, version, created_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
  ).bind(id, canvasId, body.kind, body.content, body.x, body.y, width, height, body.color, JSON.stringify(cleanMeta), actor.user.id, now, now).run()
  await writeAudit(env, { serverId, actorId: actor.user.id, action: 'canvas_node.create', targetType: 'canvas_node', targetId: id, meta: { canvasId, kind: body.kind } })
  scheduleDataChanged(env, waitUntil, 'canvas', canvasId)
  return { node: await loadCanvasNode(env, id, actor.authorization) }
})
