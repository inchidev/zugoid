import { verifyPublishedRelease } from '../../packages/deployment-core/src/release'
import type { ServerUpdateJob, UpdateCheckpoint } from '../../shared/server-updates'

type Release = Awaited<ReturnType<typeof verifyPublishedRelease>>
function compatible(value: unknown): value is { version: 1; core: string; storage: string } {
  const data = value as Record<string, unknown> | null
  return data?.version === 1 && [data.core, data.storage].every(hash => typeof hash === 'string' && /^[a-f0-9]{64}$/.test(hash))
}

// No scope comes from the request. Both contracts must be from verified
// published releases. Missing metadata on either side means a complete incremental snapshot.
export async function updateCheckpoint(job: ServerUpdateJob, target?: Release): Promise<UpdateCheckpoint | undefined> {
  if (!target || !compatible(target.storage)) return
  const source = await verifyPublishedRelease(job.sourceVersion).catch(() => undefined)
  if (!source || !compatible(source.storage) || source.storage.storage !== target.storage.storage) return
  return {
    scope: source.storage.core === target.storage.core ? 'code' : 'core',
    serverId: job.serverId, requestId: job.id,
    sourceVersion: job.sourceVersion, targetVersion: job.targetVersion,
    sourceManifest: source.checksum, targetManifest: target.checksum,
  }
}

export async function installerCheckpoint(job: ServerUpdateJob, installed: string) {
  if (job.sourceVersion !== installed) throw new Error('The installed Server version changed during the update')
  return updateCheckpoint(job, await verifyPublishedRelease(job.targetVersion).catch(() => undefined))
}
