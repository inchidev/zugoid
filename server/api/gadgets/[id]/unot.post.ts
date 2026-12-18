import { z } from 'zod'
import { getServerId } from '../../../../shared/server-id'
import { matchVersionSchema, packageSchema } from '../../../../shared/app-package'
import { cf, fail } from '../../../utils/cf'
import { requireHumanMember } from '../../../utils/guards'
import { managedApp, readAppPackage, stagePackage } from '../../../utils/app-releases'
import { parseGadgetSpec } from '../../../utils/gadget-spec'
import { gameAuth } from '../../../utils/app-unot-auth'
import { loadMatch, unotSession } from '../../../utils/app-unot'
import { parseBody } from '../../../utils/validate'

const request = z.union([
  z.object({ action: z.enum(['connect', 'disconnect', 'status']) }).strict(),
  z.object({ action: z.literal('load'), id: matchVersionSchema.shape.id.optional(), revision: z.number().int().positive() }).strict(),
])

export default defineEventHandler(async event => {
  setHeader(event, 'Cache-Control', 'private, no-store')
  const id = getRouterParam(event, 'id')!
  const { env } = cf(event)
  const actor = await requireHumanMember(event, await getServerId(env.DB))
  const app = await managedApp(env, actor, id)
  const auth = gameAuth(event, actor, id, app.spaceId)
  const body = parseBody(request, await readBody(event))
  if (body.action === 'connect') return auth.start(getRequestURL(event).origin)
  if (body.action === 'disconnect') { auth.disconnect(); return { connected: false } }
  const token = await auth.token()
  if (body.action !== 'load') return { connected: Boolean(token), studio: auth.studio }
  if (!token) fail(409, 'unot_auth', 'Connect Unot first')
  const spec = parseGadgetSpec(JSON.parse(app.draftSpecJson))
  if (spec.release && (!spec.release.game || !body.id || (spec.release.match && spec.release.match.id !== body.id)))
    fail(409, 'unot_conflict', 'Use a separate App for a different game')
  const current = spec.release && await readAppPackage(env, id, spec)
  const { game, match } = await unotSession(token, call => loadMatch(call, app.name, body.id))
  const pkg = parseBody(packageSchema, { ...current, format: 'zugoid-app-v2', id: current?.id ?? 'game.' + id,
    version: 'draft-' + body.revision, resources: current?.resources ?? [], unot: game })
  return { gadget: await stagePackage(env, actor, id, { revision: body.revision, package: pkg }, match) }
})
