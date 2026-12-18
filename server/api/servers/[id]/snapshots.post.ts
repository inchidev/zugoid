import { encryptSecret } from '../../../../shared/encrypted-secret'
import { sessionAuthFromEvent } from '../../../utils/better-auth'
import { z } from 'zod'
import { snapshotBytes } from '../../../utils/update-snapshot'
import { readServerSetting } from '../../../../shared/server-settings'
import { recoverySetting, recoveryStub, snapshotStub } from '../../../../shared/snapshots'
import { readSnapshot, snapshotPrefix } from '../../../../shared/snapshot-store'
import { getServerId } from '../../../../shared/server-id'
import { cf, fail, originOk } from '../../../utils/cf'
import { requireHumanMember } from '../../../utils/guards'
import { writeAudit } from '../../../utils/messages'
import { parseBody } from '../../../utils/validate'

const input = z.discriminatedUnion('action', [
  z.object({ action: z.literal('rotateKey') }),
  z.object({ action: z.literal('inspect'), id: z.string().regex(/^\d{17}-[0-9a-f-]{36}$/) }),
  z.object({ action: z.literal('recovery') }),
  z.object({ action: z.literal('recover'), id: z.string().regex(/^\d{17}-[0-9a-f-]{36}$/), storeId: z.string().min(1).max(200).optional(), replace: z.boolean().default(false) }),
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
  if (request.action === 'rotateKey') {
    if (!bucket || !env.FILES) fail(409, 'r2_required', 'Use a separate R2 backup bucket')
    const session = await (await sessionAuthFromEvent(event)).api.getSession({ headers: event.headers })
    if (!session || session.user.id !== member.user.id || Date.now() - new Date(session.session.createdAt).getTime() > 600000)
      fail(403, 'fresh_login_required', 'Sign in again to create a Server recovery key')
    const code = Array.from(crypto.getRandomValues(new Uint8Array(32)), b => b.toString(16).padStart(2, '0')).join('')
    const path = prefix + 'recovery-key.json'
    const wrapped = await encryptSecret(code, path, env.AUTH_SECRET)
    await writeAudit(env, { serverId, actorId: member.user.id, action: 'snapshot.rotateKey', targetType: 'server', targetId: serverId })
    await bucket.put(path, JSON.stringify(wrapped))
    return { key: 'zr1.' + serverId + '.' + code }
  }
  if (request.action === 'recovery') return { recovery: await recoveryStub(env).recoveryStatus() }
  if (request.action === 'inspect' || request.action === 'recover') {
    const view = await readSnapshot(path => snapshotBytes(env, prefix + path), serverId, request.id, env.AUTH_SECRET)
    if (view.snapshot.update && view.snapshot.update.scope !== 'full') fail(409, 'partial', 'Select a complete snapshot')
    const marker = await readServerSetting(env.DB, recoverySetting)
    const cold = !!marker?.startsWith(request.id + ':')
    const databases = view.snapshot.databases.map(({ storeId, tables }) => ({ storeId, tables }))
    if (request.action === 'inspect') return { databases, cold, objects: view.snapshot.objects, bytes: view.snapshot.bytes }
    if (!request.storeId && !cold) fail(409, 'fresh_catalog', 'Import the catalog into an isolated Server first')
    if (request.storeId && !databases.some(db => db.storeId === request.storeId)) fail(404, 'not_found', 'Database missing from snapshot')
    if (request.storeId && !request.replace) fail(409, 'confirm_replace', 'Confirm database replacement first')
    await writeAudit(env, { serverId, actorId: member.user.id, action: 'snapshot.recover', targetType: 'server', targetId: serverId,
      meta: { id: request.id, storeId: request.storeId, replace: request.replace } })
    try {
      return { recovery: await recoveryStub(env).recover(request.id, request.storeId, request.replace) }
    } catch (error) { fail(409, 'recovery_failed', error instanceof Error ? error.message : 'Recovery unavailable') }
  }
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
