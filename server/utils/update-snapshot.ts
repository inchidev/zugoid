import { verifyPublishedRelease } from '../../packages/deployment-core/src/release'
import { SERVER_BACKUP_BUCKET, readServerSetting } from '../../shared/server-settings'
import { changeUpdateRecord, type ServerUpdateJob, type SnapshotUpdate, type UpdateBackup } from '../../shared/server-updates'
import { digest, readSnapshot, snapshotPrefix } from '../../shared/snapshot-store'
import { snapshotStub } from '../../shared/snapshots'
import type { ZugoidEnv } from '../../workers/env'
import { updateStorage } from './server-updates'
import { updateCheckpoint } from './update-checkpoint'
import { serverVersion } from './version'

// Persist the verified plan once. Polls (including after an alarm restart)
// must neither refetch release manifests nor resume another job's backup.
async function plan(env: ZugoidEnv, job: ServerUpdateJob) {
  if (job.snapshotUpdate) return job.snapshotUpdate
  const target = await verifyPublishedRelease(job.targetVersion)
  const checkpoint = await updateCheckpoint(job, target)
  const update: SnapshotUpdate = { requestedAt: job.createdAt, ...checkpoint ?? {
    scope: 'full', serverId: job.serverId, requestId: job.id, sourceVersion: job.sourceVersion, targetVersion: job.targetVersion,
  } }
  const record = await changeUpdateRecord(updateStorage(env, job.serverId), current => {
    if (current.job?.id !== job.id || current.job.createdAt !== job.createdAt || current.job.buildId !== job.buildId || current.job.stage !== job.stage)
      throw new Error('Update request changed')
    current.job.snapshotUpdate ??= update
  })
  return record.job!.snapshotUpdate!
}

export async function snapshotBytes(env: ZugoidEnv, path: string) {
  const bytes = env.BACKUPS ? await (await env.BACKUPS.get(path))?.arrayBuffer() : await snapshotStub(env).localSnapshotRead(path)
  if (!bytes) throw new Error('Missing snapshot object')
  return new Uint8Array(bytes)
}

export async function updateSnapshot(env: ZugoidEnv, job: ServerUpdateJob) {
  if (serverVersion(env) !== job.sourceVersion) throw new Error('The installed Server version changed during the update')
  const update = await plan(env, job)
  const result = await snapshotStub(env).startUpdateSnapshot(update)
  if (result?.phase === 'failed') throw new Error(result.error || 'Incremental snapshot failed')
  if (result?.phase !== 'complete') return null
  const prefix = snapshotPrefix(job.serverId)
  const key = prefix + 'snapshots/' + result.id + '.json'
  const bytes = await snapshotBytes(env, key)
  const { snapshot } = await readSnapshot(async () => bytes, job.serverId, result.id, env.AUTH_SECRET!)
  if (snapshot.version !== job.sourceVersion || JSON.stringify(snapshot.update) !== JSON.stringify(update))
    throw new Error('The stored snapshot does not belong to this update')
  const bucket = env.BACKUPS ? await readServerSetting(env.DB, SERVER_BACKUP_BUCKET) || env.BACKUP_BUCKET_NAME || '' : ''
  const backup: UpdateBackup = {
    format: 'incremental-v1', scope: update.scope, destination: env.BACKUPS ? 'bucket' : 'download',
    key, bucket, sizeBytes: bytes.length, sha256: await digest(bytes), added: snapshot.added, createdAt: snapshot.createdAt, verified: false,
  }
  return { backup, bytes }
}
