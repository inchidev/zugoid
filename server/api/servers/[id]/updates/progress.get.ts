import { snapshotStub } from '../../../../../shared/snapshots'
import { serverVersion } from '../../../../utils/version'
import { hostUpdaterToken } from '../../../../utils/host-updates'
import { serverUpdateLaunchUrl, updateConfiguration, updateOwner } from '../../../../utils/server-updates'

export default defineEventHandler(async (event) => {
  setHeader(event, 'Cache-Control', 'no-store')
  const { env, serverId } = await updateOwner(event)
  const config = await updateConfiguration(event, env, serverId)
  const job = config.value.job
  // Progress is optional during a rollout. Never hide the durable job status.
  let snapshot = null
  if (job?.stage === 'backing_up' && job.snapshotUpdate && env.SERVER_DO) {
    snapshot = await snapshotStub(env).updateSnapshotProgress(job.id, job.createdAt).catch(() => null)
  }
  return { installedVersion: serverVersion(env), configured: true, mode: hostUpdaterToken(env) ? 'host' : 'installer', job, snapshot, buildUrl: null, launchUrl: await serverUpdateLaunchUrl(env, job, getRequestURL(event).origin) }
})
