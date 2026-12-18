import { getServerId } from '../../../../shared/server-id'
import { z } from 'zod'
import type { GadgetDetailDTO } from '../../../../shared/gadgets'
import { studioAppToken } from '../../../utils/outbound-mcp'
import { managedApp } from '../../../utils/app-releases'
import { cf, fail } from '../../../utils/cf'
import { publishGadget } from '../../../utils/gadget-catalog'
import { requireHumanMember, requireMember } from '../../../utils/guards'
import { parseBody } from '../../../utils/validate'

const bodySchema = z.object({ revision: z.number().int().positive(), unot: z.literal(true).optional() }).strict()

export default defineEventHandler(async (event): Promise<{ gadget: GadgetDetailDTO }> => {
  const { env } = cf(event)
  const body = parseBody(bodySchema, await readBody(event))
  const id = getRouterParam(event, 'id')!
  const actor = await (body.unot ? requireHumanMember : requireMember)(event, await getServerId(env.DB))
  if (!body.unot) return { gadget: await publishGadget(env, actor, id, body.revision) }
  const app = await managedApp(env, actor, id)
  const token = await studioAppToken(env, actor.authorization, app.spaceId)
  if (!token) fail(409, 'unot_auth', 'Publish from the connected Unot studio')
  const key = 'app.unot.publish.' + id
  const lease = crypto.randomUUID()
  const lock = await env.DB.prepare(`INSERT INTO server_settings(key,value,updated_at) VALUES(?,?,?)
    ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at WHERE updated_at<? RETURNING key`)
    .bind(key, lease, new Date().toISOString(), new Date(Date.now() - 90000).toISOString()).first()
  if (!lock) fail(409, 'unot_busy', 'A game build is already in progress')
  try {
    return { gadget: await publishGadget(env, actor, id, body.revision, undefined, token) }
  } finally {
    await env.DB.prepare('DELETE FROM server_settings WHERE key=? AND value=?').bind(key, lease).run()
  }
})
