import { z } from 'zod'
import { cf } from '../../utils/cf'
import { pairDevice } from '../../utils/devices'
import { parseBody } from '../../utils/validate'

const bodySchema = z.object({
  code: z.string().trim().min(1).max(128),
  name: z.string().trim().min(1).max(80).optional(),
  platform: z.enum(['macos', 'windows', 'linux']).default('macos'),
}).strict()

/** Zugoid for Mac redeems its one-use pairing code and receives the device token once. */
export default defineEventHandler(async (event) => {
  const { env } = cf(event)
  const body = parseBody(bodySchema, await readBody(event))
  const paired = await pairDevice(env, body.code, body.platform, body.name)
  setHeader(event, 'Cache-Control', 'no-store')
  return paired
})
