import { authorize, authorizeResource, ServerAction } from '../../../../shared/authorization'
import { Permission } from '../../../../shared/permissions'
import { storeCreate, type StoreRpc } from '../../../../shared/data-store'
import { creationSpaceId } from '../../../../shared/spaces'
import { newId } from '../../../../shared/ids'
import { asRpc, cf, fail } from '../../../utils/cf'
import { dataNameWrite } from '../../../utils/data-conflicts'
import { requireMember } from '../../../utils/guards'
import { auditStatement } from '../../../utils/messages'
import { parseBody } from '../../../utils/validate'
import { signalDataChanged } from '../../../../workers/data-events'

export default defineEventHandler(async event => {
  const { env } = cf(event)
  const { authorization } = await requireMember(event, getRouterParam(event, 'id')!, Permission.manageDatabases)
  authorize(authorization, ServerAction.manageData)
  authorizeResource(authorization, 'databases', '*')
  const space = creationSpaceId(authorization)
  if (!space) fail(403, 'forbidden', 'Choose a Space first')
  if (!env.DATA_DO) fail(503, 'data_unavailable', 'Database storage is unavailable')
  const { name, table } = parseBody(storeCreate, await readBody(event))
  if (await env.DB.prepare('SELECT id FROM data_stores WHERE space_id=? AND lower(name)=lower(?)').bind(space, name).first()) {
    fail(409, 'duplicate_name', 'Database name already used')
  }
  const id = newId()
  const key = crypto.randomUUID()
  const actorId = authorization.principal.id
  const audit = await auditStatement(env, { serverId: authorization.serverId, actorId, action: 'database.create', targetType: 'database', targetId: id, meta: { name, table }, authorization })
  await asRpc<StoreRpc>(env.DATA_DO.getByName(key)).initialize(table)
  await dataNameWrite(() => env.DB.batch([
    env.DB.prepare('INSERT INTO data_stores(id,space_id,storage_key,name,created_by) VALUES(?,?,?,?,?)').bind(id, space, key, name, actorId),
    audit,
  ]))
  void signalDataChanged(env, 'database', id, id)
  return { id, name }
})
