import { z } from 'zod'
import { Permission } from '../../../shared/permissions'
import { getServerId } from '../../../shared/server-id'
import { cf } from '../../utils/cf'
import { createDevicePairing } from '../../utils/devices'
import { requireMember } from '../../utils/guards'
import { parseBody } from '../../utils/validate'

const bodySchema = z.object({ name: z.string().trim().min(1).max(80).default('This Mac') }).strict()

/** A one-use code that lets Zugoid for Mac pair one computer with this Server. */
export default defineEventHandler(async (event) => {
  const { env } = cf(event)
  const actor = await requireMember(event, await getServerId(env.DB), Permission.useComputer)
  const { name } = parseBody(bodySchema, await readBody(event))
  const pairing = await createDevicePairing(env, actor.user.id, name)
  setHeader(event, 'Cache-Control', 'no-store')
  return pairing
})
