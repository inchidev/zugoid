import { z } from 'zod'
import { snapshotBytes } from '../../../utils/update-snapshot'
import { snapshotStub } from '../../../../shared/snapshots'
import { readSnapshot, snapshotPrefix } from '../../../../shared/snapshot-store'
import { getServerId } from '../../../../shared/server-id'
import { cf, fail, originOk } from '../../../utils/cf'
import { requireHumanMember } from '../../../utils/guards'
import { writeAudit } from '../../../utils/messages'
import { parseBody } from '../../../utils/validate'

const input = z.discriminatedUnion('action', [
  z.object({ action: z.literal('start'), reconcile: z.boolean().optional() }),
  z.object({ action: z.literal('list'), cursor: z.string().max(4096).optional() }),
  z.object({ action: z.literal('status') }),
  z.object({ action: z.literal('download'), id: z.string().regex(/^\d{17}-[0-9a-f-]{36}(-code|-core)?$/), storeId: z.string().max(200).optional() }),
])

export default defineEventHandler(async event => {
  if (!await originOk(event)) fail(403, 'bad_origin', 'Invalid request origin')
  setHeader(event, 'Cache-Control', 'no-store')
  const serverId = getRouterParam(event, 'id')!
  const member = await requireHumanMember(event, serverId)
  if (!member.isOwner) fail(403, 'forbidden', 'Only the Server Owner can access snapshots')
  const { env } = cf(event)
  const bucket = env.BACKUPS
  if ((!bucket && (!env.TICKETS || env.FILES)) || !env.AUTH_SECRET || (bucket && bucket === env.FILES) || serverId !== await getServerId(env.DB))
    fail(409, 'snapshot_unavailable', 'A separate backup bucket is required')
  const request = parseBody(input, await readBody(event))
  const prefix = snapshotPrefix(serverId)
  const runner = snapshotStub(env)
  if (request.action === 'status') return { job: await runner.snapshotStatus() }
  if (request.action === 'list') {
    if (!bucket) return runner.localSnapshotList(prefix + 'snapshots/', request.cursor)
    const page = await bucket.list({ prefix: prefix + 'snapshots/', limit: 100, cursor: request.cursor })
    return { ids: page.objects.map(o => o.key.slice((prefix + 'snapshots/').length, -5)), cursor: page.truncated ? page.cursor : undefined }
  }
  await writeAudit(env, {
    serverId, actorId: member.user.id, action: 'snapshot.' + request.action, targetType: 'server', targetId: serverId,
    meta: request.action === 'download' ? { id: request.id, storeId: request.storeId } : { reconcile: !!request.reconcile },
  })
  if (request.action === 'start') return { job: await runner.startSnapshot(request.reconcile) }
  const source = await readSnapshot(path => snapshotBytes(env, prefix + path), serverId, request.id, env.AUTH_SECRET)
  if (request.storeId && !source.snapshot.databases.some(db => db.storeId === request.storeId)) fail(404, 'not_found', 'Database missing from snapshot')
  setHeader(event, 'Content-Type', 'application/x-tar')
  setHeader(event, 'Content-Disposition', `attachment; filename="zugoid-snapshot-${request.id}.tar"`)
  return source.archive(request.storeId)
})
