import { updateZugoid } from '../../packages/deployment-core/src/installer'
import { getServerId } from '../../shared/server-id'
import { changeUpdateRecord, type ServerUpdateJob } from '../../shared/server-updates'
import type { ZugoidEnv } from '../../workers/env'
import { cloudflareAccessToken } from './cloudflare-account-access'
import { ensureMigrated } from './db'
import { serverDeployment, updateStorage } from './server-updates'
import { updateSnapshot, snapshotBytes } from './update-snapshot'
import { digest } from '../../shared/snapshot-store'
import { serverVersion } from './version'

/**
 * An update this Server runs itself with the Cloudflare access its Owner kept
 * here. It advances in Durable Object alarms, so no browser tab has to stay
 * open, and each stage is recorded before it starts. Uploading replaces this
 * code, so the new version finishes the job: it confirms its own version and
 * migrations instead of fetching its public origin.
 */
export const SELF_EXECUTOR = 'server-'
export const isSelfRun = (job: ServerUpdateJob | null | undefined) => Boolean(job?.buildId?.startsWith(SELF_EXECUTOR))
export const updateRunnerName = (serverId: string) => `update:${serverId}`
const message = (error: unknown) => (error as { data?: { error?: { message?: string } } })?.data?.error?.message || (error instanceof Error ? error.message : '') || 'The update step failed'

type Attempts = { get(key: string): Promise<number | undefined>; put(key: string, value: number): Promise<void> }
type Runner = { attempts: Attempts; watchdog(ms: number): Promise<void> }

async function setStage(env: ZugoidEnv, jobId: string, change: (job: ServerUpdateJob) => void) {
  const store = updateStorage(env, await getServerId(env.DB))
  return changeUpdateRecord(store, record => {
    if (record.job?.id !== jobId || !isSelfRun(record.job)) throw new Error('Update request changed')
    change(record.job)
    record.job.updatedAt = new Date().toISOString()
    if (['complete', 'failed', 'cancelled'].includes(record.job.stage)) { record.backupToken = null; record.backupBusy = false }
  })
}

/** One step of a self-run update. Returns the delay before the next step, or null when settled. */
export async function advanceSelfUpdate(env: ZugoidEnv, runner: Runner): Promise<number | null> {
  const { value } = await updateStorage(env, await getServerId(env.DB)).read()
  const job = value.job
  if (!job || !isSelfRun(job) || !['backing_up', 'updating', 'verifying'].includes(job.stage)) return null
  try {
    if (job.stage === 'backing_up') {
      if (!env.BACKUPS) throw new Error('A separate backup bucket is required for self-update')
      const snapshot = await updateSnapshot(env, job)
      if (!snapshot) return 5000
      const backup = { ...snapshot.backup, verified: true }
      await setStage(env, job.id, current => { current.backup = backup; current.stage = 'updating'; current.error = null })
      return 0
    }
    if (job.stage === 'updating') {
      if (serverVersion(env) === job.targetVersion) { await setStage(env, job.id, current => { current.stage = 'verifying' }); return 0 }
      if (serverVersion(env) !== job.sourceVersion || !job.backup?.verified || job.backup.format !== 'incremental-v1' ||
          await digest(await snapshotBytes(env, job.backup.key)) !== job.backup.sha256) throw new Error('Missing or changed update snapshot')
      const attempt = (await runner.attempts.get(`upload:${job.id}`) ?? 0) + 1
      if (attempt > 3) throw new Error('The new release could not be uploaded after three attempts')
      await runner.attempts.put(`upload:${job.id}`, attempt)
      // The upload replaces this Worker; a later alarm resumes even if this one is cut short.
      await runner.watchdog(180_000)
      const deployment = await serverDeployment(env)
      if (!deployment) throw new Error('This Server no longer reports its Cloudflare account')
      const { token, accountId } = await cloudflareAccessToken(env)
      await updateZugoid(token, { accountId, workerName: deployment.workerName, targetVersion: job.targetVersion }, { verify: false })
      await setStage(env, job.id, current => { current.stage = 'verifying' })
      return 15_000
    }
    if (serverVersion(env) === job.targetVersion) {
      await ensureMigrated(env.DB, env)
      await setStage(env, job.id, current => { current.stage = 'complete'; current.error = null })
      return null
    }
    const checks = (await runner.attempts.get(`verify:${job.id}`) ?? 0) + 1
    await runner.attempts.put(`verify:${job.id}`, checks)
    if (checks > 40) throw new Error('The new version did not start within ten minutes')
    return 15_000
  } catch (error) {
    // Before the upload nothing changed; after it starts the Worker needs checking.
    const before = job.stage === 'backing_up'
    await setStage(env, job.id, current => { current.stage = before ? 'failed' : 'attention'; current.error = message(error) }).catch(() => undefined)
    return null
  }
}
