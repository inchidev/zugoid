import { getServerId } from '../../../../shared/server-id'
import { readLimitedStream } from '../../../../workers/inbound-email-signature'
import { cf, fail } from '../../../utils/cf'
import { requireMember } from '../../../utils/guards'
import { stagePackage, stageSchema } from '../../../utils/app-releases'
import { parseBody } from '../../../utils/validate'

export default defineEventHandler(async event => {
  const { env } = cf(event)
  const actor = await requireMember(event, await getServerId(env.DB))
  const body = await readLimitedStream(toWebRequest(event).body, 1_000_000)
  if (!body.ok) fail(413, 'app_too_large', 'Package request exceeds 1 MB')
  let value: unknown
  try { value = JSON.parse(new TextDecoder().decode(body.bytes)) }
  catch { fail(400, 'bad_request', 'Invalid JSON package') }
  return { gadget: await stagePackage(env, actor, getRouterParam(event, 'id')!, parseBody(stageSchema, value)) }
})
