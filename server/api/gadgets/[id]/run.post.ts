import { z } from 'zod'
import { getServerId } from '../../../../shared/server-id'
import { readLimitedStream } from '../../../../workers/inbound-email-signature'
import { cf, fail } from '../../../utils/cf'
import { requireMember } from '../../../utils/guards'
import { appReadSchema, appWriteSchema, callApp } from '../../../utils/app-operations'
import { appRequest } from '../../../utils/app-request'
import { parseBody } from '../../../utils/validate'

export default defineEventHandler(async event => {
  const { env } = cf(event)
  const actor = await requireMember(event, await getServerId(env.DB))
  const { appId, deployment, preview } = appRequest(event)
  const body = await readLimitedStream(toWebRequest(event).body, 16000)
  if (!body.ok) fail(413, 'app_too_large', 'Operation exceeds 16 KB')
  let input: unknown
  try { input = JSON.parse(new TextDecoder().decode(body.bytes)) }
  catch { fail(400, 'bad_request', 'Invalid App operation') }
  const args = parseBody(z.record(z.string(), z.unknown()), input)
  const call = parseBody(z.union([appReadSchema, appWriteSchema]), { ...args, appId, deployment })
  setHeader(event, 'Cache-Control', 'private, no-store')
  return { result: await callApp(env, actor.authorization, call, preview) }
})
