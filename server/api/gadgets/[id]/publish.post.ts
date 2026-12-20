import { getServerId } from '../../../../shared/server-id'
import { z } from 'zod'
import type { GadgetDetailDTO } from '../../../../shared/gadgets'
import { cf } from '../../../utils/cf'
import { publishGadget } from '../../../utils/gadget-catalog'
import { requireMember } from '../../../utils/guards'
import { parseBody } from '../../../utils/validate'

const bodySchema = z.object({ revision: z.number().int().positive() }).strict()

export default defineEventHandler(async (event): Promise<{ gadget: GadgetDetailDTO }> => {
  const { env } = cf(event)
  const body = parseBody(bodySchema, await readBody(event))
  const id = getRouterParam(event, 'id')!
  const actor = await requireMember(event, await getServerId(env.DB))
  return { gadget: await publishGadget(env, actor, id, body.revision) }
})
