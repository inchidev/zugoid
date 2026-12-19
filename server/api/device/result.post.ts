import { z } from 'zod'
import { cf, fail } from '../../utils/cf'
import { deviceFromBearer, finishDeviceCommand } from '../../utils/devices'
import { parseBody } from '../../utils/validate'

const bodySchema = z.object({
  id: z.string().min(8).max(64),
  ok: z.boolean(),
  result: z.unknown().optional(),
  error: z.string().max(2000).optional(),
}).strict()

/** A paired computer reports what happened to one command. */
export default defineEventHandler(async (event) => {
  const { env } = cf(event)
  const device = await deviceFromBearer(env, event)
  if (!device) fail(401, 'device_unauthorized', 'Send a paired device token')
  const body = parseBody(bodySchema, await readBody(event))
  await finishDeviceCommand(env, device.id, body.id, body.ok, body.result, body.error)
  setHeader(event, 'Cache-Control', 'no-store')
  return { ok: true }
})
