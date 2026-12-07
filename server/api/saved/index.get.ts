import { z } from 'zod'
import { getServerId } from '../../../shared/server-id'
import { cf } from '../../utils/cf'
import { requireHumanMember } from '../../utils/guards'
import { listSavedItems } from '../../utils/saved-items'

const pageSchema = z.coerce.number().int().min(1).max(10000).catch(1)
export default defineEventHandler(async event => {
  setHeader(event, 'Cache-Control', 'private, no-store')
  const { env } = cf(event)
  const member = await requireHumanMember(event, await getServerId(env.DB))
  return listSavedItems(env, member, pageSchema.parse(getQuery(event).page))
})
