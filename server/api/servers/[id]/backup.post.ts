import { changeUpdateRecord } from '../../../../shared/server-updates'
import { updateStorage } from '../../../utils/server-updates'
import { serverVersion } from '../../../utils/version'
import { cf, requireFiles, fail, originOk } from '../../../utils/cf'
import { requireMember } from '../../../utils/guards'
import { writeAudit } from '../../../utils/messages'
import { updateSnapshot } from '../../../utils/update-snapshot'
import { createServerBackup } from '../../../utils/server-backup'

export default defineEventHandler(async (event) => {
  if (!await originOk(event)) fail(403, 'bad_origin', 'Invalid request origin')
  const serverId = getRouterParam(event, 'id')!
  const member = await requireMember(event, serverId)
  if (!member.isOwner) fail(403, 'forbidden', 'Only the owner can download backups')

  const { env } = cf(event)
  requireFiles(env)
  const createdAt = new Date().toISOString()
  const version = serverVersion(env)
  const updateId = getQuery(event).update
  if (updateId !== undefined) {
    setHeader(event, 'Cache-Control', 'no-store')
    const store = updateStorage(env, serverId)
    const { value } = await store.read()
    if (getQuery(event).checkpointVersion !== '3' || env.BACKUPS || typeof updateId !== 'string' || value.job?.id !== updateId || value.job.stage !== 'queued')
      fail(409, 'backup_request', 'Start an incremental update from the current Server interface')
    const result = await updateSnapshot(env, value.job)
    if (!result) return { pending: true }
    await changeUpdateRecord(store, record => {
      if (record.job?.id !== updateId || record.job.createdAt !== value.job!.createdAt || record.job.stage !== 'queued') throw new Error('The update request changed during backup')
      if (!record.job.backup?.verified) record.job.backup = result.backup
    })
    setHeader(event, 'Content-Type', 'application/octet-stream')
    setHeader(event, 'Content-Disposition', 'attachment; filename="zugoid-update-' + updateId + '.json"')
    return result.bytes
  }
  await writeAudit(env, {
    serverId,
    actorId: member.user.id,
    action: 'backup.download',
    targetType: 'server',
    targetId: serverId,
    meta: { format: 'zugoid-tar-v1', version },
  })

  const stamp = createdAt.replaceAll(':', '-').replace('.000Z', 'Z')
  setHeader(event, 'Content-Type', 'application/x-tar')
  setHeader(event, 'Content-Disposition', `attachment; filename="zugoid-backup-${stamp}.tar"`)
  setHeader(event, 'Cache-Control', 'no-store, max-age=0')
  setHeader(event, 'Cross-Origin-Resource-Policy', 'same-origin')
  setHeader(event, 'X-Content-Type-Options', 'nosniff')
  return createServerBackup(env, createdAt, version)
})
