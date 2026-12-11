import { getServerId } from '../../../shared/server-id'
import { Permission } from '../../../shared/permissions'
import { cf } from '../../utils/cf'
import { requireCanvasNode } from '../../utils/data-resources'
import { requireMember } from '../../utils/guards'
import { writeAudit } from '../../utils/messages'
import { scheduleDataChanged } from '../../../workers/data-events'

export default defineEventHandler(async (event) => {
  const serverId = await getServerId(cf(event).env.DB)
  const actor = await requireMember(event, serverId, Permission.writeData)
  const id = getRouterParam(event, 'id')!
  const { env, waitUntil } = cf(event)
  const node = await requireCanvasNode(env, id, actor.authorization, true)
  await env.DB.prepare('DELETE FROM canvas_nodes WHERE id = ?').bind(id).run()
  await writeAudit(env, { serverId, actorId: actor.user.id, action: 'canvas_node.delete', targetType: 'canvas_node', targetId: id, meta: { canvasId: node.canvasId } })
  scheduleDataChanged(env, waitUntil, 'canvas', node.canvasId)
  return { ok: true }
})
