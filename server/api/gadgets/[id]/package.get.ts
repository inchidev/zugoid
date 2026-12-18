import { z } from 'zod'
import { getServerId } from '../../../../shared/server-id'
import { cf } from '../../../utils/cf'
import { requireMember } from '../../../utils/guards'
import { managedApp, readAppPackage, versionSpec } from '../../../utils/app-releases'
import { parseGadgetSpec } from '../../../utils/gadget-spec'
import { parseBody } from '../../../utils/validate'

export default defineEventHandler(async event => {
  const { env } = cf(event)
  const actor = await requireMember(event, await getServerId(env.DB))
  const app = getRouterParam(event, 'id')!
  const row = await managedApp(env, actor, app)
  setHeader(event, 'Cache-Control', 'private, no-store')
  const { version, history } = parseBody(z.object({ version: z.coerce.number().int().positive().optional(), history: z.literal('1').optional() }), getQuery(event))
  if (history) {
    const releases = await env.DB.prepare(`SELECT version, created_at AS createdAt, json_extract(spec_json,'$.release.digest') AS digest,
      json_extract(spec_json,'$.release.version') AS label FROM gadget_versions WHERE gadget_id=?
      AND json_extract(spec_json,'$.release') IS NOT NULL ORDER BY version DESC LIMIT 50`).bind(app).all()
    return { releases: releases.results }
  }
  const spec = version ? await versionSpec(env, app, version) : parseGadgetSpec(JSON.parse(row.draftSpecJson))
  return readAppPackage(env, app, spec, false)
})
