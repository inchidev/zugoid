import { z } from 'zod'
import { nowIso } from '../../../../shared/ids'
import { Permission } from '../../../../shared/permissions'
import { cf } from '../../../utils/cf'
import { requireMember } from '../../../utils/guards'
import { auditStatement } from '../../../utils/messages'
import { faviconVersion, isFaviconPng, MAX_FAVICON_BASE64_LENGTH, SERVER_FAVICON_KEY } from '../../../utils/server-favicon'
import { parseBody } from '../../../utils/validate'

const faviconRequest = z.object({
  png: z.base64().max(MAX_FAVICON_BASE64_LENGTH).refine(isFaviconPng, 'Favicon must be a 32 × 32 PNG image').nullable(),
})

export default defineEventHandler(async (event) => {
  const serverId = getRouterParam(event, 'id')!
  const member = await requireMember(event, serverId, Permission.manageServer)
  const { env } = cf(event)
  const { png } = parseBody(faviconRequest, await readBody(event))
  const update = png === null
    ? env.DB.prepare('DELETE FROM server_settings WHERE key = ?').bind(SERVER_FAVICON_KEY)
    : env.DB.prepare(`INSERT INTO server_settings (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`).bind(SERVER_FAVICON_KEY, png, nowIso())
  await env.DB.batch([update, await auditStatement(env, {
    serverId,
    actorId: member.user.id,
    action: png === null ? 'server.favicon.delete' : 'server.favicon.update',
    targetType: 'server',
    targetId: serverId,
    authorization: member.authorization,
  })])
  return { faviconVersion: await faviconVersion(png) }
})
