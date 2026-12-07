import { z } from 'zod'
import { getServerId } from '../../../shared/server-id'
import { cf } from '../../utils/cf'
import { requireHumanMember } from '../../utils/guards'
import { openPersonalAgent } from '../../utils/personal-agent'
import { parseBody } from '../../utils/validate'

const bodySchema = z.object({ spaceId: z.uuid().optional(), candidateId: z.string().min(1).max(200).optional() }).strict()

export default defineEventHandler(async event => {
  setHeader(event, 'Cache-Control', 'private, no-store')
  const { env } = cf(event)
  const member = await requireHumanMember(event, await getServerId(env.DB))
  const { spaceId, candidateId } = parseBody(bodySchema, await readBody(event))
  return { personal: await openPersonalAgent(env, member, spaceId, candidateId) }
})
