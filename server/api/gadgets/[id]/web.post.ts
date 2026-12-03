import { getServerId } from '../../../../shared/server-id'
import { readLimitedStream } from '../../../../workers/inbound-email-signature'
import { cf, fail } from '../../../utils/cf'
import { requireMember } from '../../../utils/guards'
import { runWebApp } from '../../../utils/web-app'
import { webAppSelection } from '../../../utils/web-app-request'

export default defineEventHandler(async event => {
  const { env } = cf(event)
  const actor = await requireMember(event, await getServerId(env.DB))
  setHeader(event, 'Cache-Control', 'private, no-store')
  const body = await readLimitedStream(toWebRequest(event).body, 16_000)
  if (!body.ok) fail(413, 'app_request_too_large', 'The App request is too large.')
  let input: unknown
  try { input = JSON.parse(new TextDecoder().decode(body.bytes)) }
  catch { fail(400, 'invalid_app_request', 'The App request must be JSON.') }
  return runWebApp(env, actor, getRouterParam(event, 'id')!, webAppSelection(event), input)
})
