import { scheduleDataChanged } from '../../../../workers/data-events'
import { z } from 'zod'
import { archiveKey, verifyPart } from '../../../../shared/data-archive-signature'
import type { StoreRpc } from '../../../../shared/data-store'
import { sha256Hex } from '../../../../shared/server-settings'
import { asRpc, cf, fail } from '../../../utils/cf'
import { requireHumanMember } from '../../../utils/guards'
import { writeAudit } from '../../../utils/messages'
import { parseBody } from '../../../utils/validate'

const envelope = z.object({ mac: z.string().length(44), payload: z.string().min(1).max(8_000_000) })
const restoreRequest = z.object({
  archive: z.uuid(),
  ticket: envelope,
  action: z.enum(['inspect', 'upload', 'activate']),
  target: z.string().max(150).optional(),
  first: z.int().nonnegative().optional(),
  parts: z.array(envelope).min(1).max(16).optional(),
  replace: z.boolean().default(false),
})

export default defineEventHandler(async event => {
  const { env, waitUntil } = cf(event)
  const serverId = getRouterParam(event, 'id')!
  const member = await requireHumanMember(event, serverId)
  if (!member.isOwner) fail(403, 'forbidden', 'Only the Server Owner can restore databases')
  if (!env.DATA_DO || !env.AUTH_SECRET) fail(503, 'data_unavailable', 'Database storage or the Server secret is missing')
  const input = parseBody(restoreRequest, await readBody(event))
  const { archive, ticket, action, first, parts } = input
  const signingKey = await archiveKey(env.AUTH_SECRET)
  if (!await verifyPart(signingKey, archive, -1, ticket)) fail(400, 'invalid_backup', 'Invalid backup signature. Check the Server and AUTH_SECRET.')
  const manifest = JSON.parse(ticket.payload) as { serverId: string; storeId: string; archive: string; parts: number; catalog: string }
  if (manifest.serverId !== serverId || manifest.archive !== archive) fail(400, 'wrong_server', 'This backup belongs to another Server')
  const id = manifest.storeId
  const current = await env.DB.prepare('SELECT storage_key AS key,catalog_revision AS revision FROM data_stores WHERE id=?')
    .bind(id).first<{ key: string; revision: string }>()
  if (!current) fail(404, 'missing_catalog', 'Restore the Server catalog first. This database is missing.')
  const pending = current.key.startsWith('restore:')
  if (current.key.startsWith('purge:') || (pending && current.key.split(':')[1] !== archive))
    fail(409, 'wrong_archive', 'Select the archive used to restore the Server catalog.')
  if (current.revision !== manifest.catalog)
    fail(409, 'catalog_changed', 'The table schema or linked pages changed. Restore the matching Server catalog in an isolated Server first.')
  const store = (key: string) => asRpc<StoreRpc>(env.DATA_DO!.getByName(key))
  if (input.target === current.key && current.key.startsWith('copy:' + archive + ':'))
    return { done: true, next: manifest.parts, target: current.key, live: true }

  // A fresh catalog import must never reuse an already edited object in this namespace.
  if (pending && current.key === 'restore:' + archive) {
    const key = current.key + ':' + crypto.randomUUID()
    const saved = await env.DB.prepare('UPDATE data_stores SET storage_key=? WHERE id=? AND storage_key=? RETURNING id')
      .bind(key, id, current.key).first()
    if (!saved) fail(409, 'restore_changed', 'Another recovery started. Retry.')
    current.key = key
  }
  const old = pending ? null : store(current.key)
  const revision = old ? await old.revision() : 0
  const target = 'copy:' + archive + ':' + await sha256Hex(JSON.stringify([serverId, id, current.key, revision]))
  const db = store(target)
  const status = (next: number) => ({ next, target, live: !pending, done: false })
  if (action === 'inspect') return status(await db.progress(id, target))
  if (input.target !== target) fail(409, 'restore_changed', 'Database changed during recovery. Inspect the archive again.')
  if (old && !input.replace) fail(409, 'confirm_replace', 'Confirm replacement of the current database first.')
  if (action === 'upload') {
    if (first === undefined || !parts || first + parts.length > manifest.parts || parts.reduce((n, v) => n + v.payload.length, 0) > 8_000_000)
      fail(400, 'invalid_part', 'Invalid backup range')
    for (const [i, part] of parts.entries()) {
      if (!await verifyPart(signingKey, archive, first + i, part)) fail(400, 'invalid_part', 'Invalid or out-of-order backup part')
    }
    return status(await db.restore(first, parts.map(p => p.payload), id, target))
  }
  if (await db.progress(id, target) !== manifest.parts) fail(409, 'restore_incomplete', 'Finish uploading this database before switching.')
  if (old && !await old.fence(revision, id, current.key)) fail(409, 'restore_changed', 'Database changed during recovery. Retry.')
  const activated = await env.DB.prepare(`UPDATE data_stores SET storage_key=? WHERE id=? AND storage_key=? AND catalog_revision=? RETURNING id`)
    .bind(target, id, current.key, manifest.catalog).first()
  if (!activated) fail(409, 'restore_changed', 'The database changed during recovery. Reload and retry.')
  await writeAudit(env, { serverId, actorId: member.user.id, action: 'backup.restore_database', targetType: 'data_store', targetId: id,
    meta: { archive, replaced: !pending, parts: manifest.parts } })
  const tables = await env.DB.prepare('SELECT table_id FROM data_store_tables WHERE store_id=?').bind(id).all<{ table_id: string }>()
  for (const table of tables.results) scheduleDataChanged(env, waitUntil, 'database', table.table_id, table.table_id)
  return { ...status(manifest.parts), done: true }
})
