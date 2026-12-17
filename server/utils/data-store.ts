import type { H3Event } from 'h3'
import { getServerId } from '../../shared/server-id'
import { authorize, authorizeResource, ServerAction } from '../../shared/authorization'
import { Permission } from '../../shared/permissions'
import { spaceAllowed } from '../../shared/spaces'
import type { StoreFailure, StoreRpc } from '../../shared/data-store'
import { asRpc, cf, fail } from './cf'
import { requireMember } from './guards'

export function storeResult<T extends object>(result: T | StoreFailure): T {
  if ('error' in result) fail(result.status, 'data_store', result.error)
  return result
}

export async function openStore(event: H3Event, operation: 'read' | 'schema' | 'write') {
  const { env } = cf(event)
  const id = getRouterParam(event, 'id')!
  const permissions = { read: Permission.readData, schema: Permission.manageDatabases, write: Permission.writeData }
  const actions = { read: ServerAction.readRecords, schema: ServerAction.manageData, write: ServerAction.writeRecords }
  const { authorization } = await requireMember(event, await getServerId(env.DB), permissions[operation])
  authorize(authorization, actions[operation])
  authorizeResource(authorization, 'databases', id)
  const entry = await env.DB.prepare('SELECT space_id AS spaceId,storage_key AS key FROM data_stores WHERE id=? AND deleted_at IS NULL')
    .bind(id).first<{ spaceId: string; key: string }>()
  if (!entry || !spaceAllowed(authorization, entry.spaceId)) fail(404, 'not_found', 'Database not found')
  if (!env.DATA_DO) fail(503, 'data_unavailable', 'Database storage is unavailable')
  const key = entry.key.replace(/^restore:/, '')
  const db = asRpc<StoreRpc>(env.DATA_DO.getByName(key))
  if (entry.key !== key) {
    // Resume a logical restore without ever serving a partly imported database.
    for (let part = 0, i = 0; i < 24; i++) {
      const page = await env.DB.prepare('SELECT payload FROM data_restore_pages WHERE store_id=? AND part=?')
        .bind(id, part).first<{ payload: string }>()
      if (!page || page.payload === 'complete') {
        if (page) await env.DB.batch([
          env.DB.prepare('UPDATE data_stores SET storage_key=? WHERE id=? AND storage_key=?').bind(key, id, entry.key),
          env.DB.prepare('DELETE FROM data_restore_pages WHERE store_id=?').bind(id),
        ])
        const ready = await env.DB.prepare('SELECT id FROM data_stores WHERE id=? AND storage_key=? AND deleted_at IS NULL').bind(id, key).first()
        if (!ready) fail(503, 'restore_incomplete', 'Incomplete database backup')
        return db
      }
      part = await db.restore(part, page.payload)
    }
    fail(503, 'restore_pending', 'Restoring database. Retry to continue.')
  }
  return db
}
