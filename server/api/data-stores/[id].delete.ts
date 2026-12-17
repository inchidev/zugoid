import { getServerId } from '../../../shared/server-id'
import { Permission } from '../../../shared/permissions'
import { cf } from '../../utils/cf'
import { changeDataTrash } from '../../utils/data-trash'
import { requireMember } from '../../utils/guards'

export default defineEventHandler(async event => {
  const { env } = cf(event)
  const { authorization } = await requireMember(event, await getServerId(env.DB), Permission.manageDatabases)
  return changeDataTrash(env, authorization, 'store', getRouterParam(event, 'id')!, 'trash')
})
