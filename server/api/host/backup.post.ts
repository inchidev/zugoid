import { getServerId } from '../../../shared/server-id'
import { uploadBackupToR2 } from '../../../shared/r2-backup'
import { cf, fail } from '../../utils/cf'
import { serverReady } from '../../utils/db'
import { hostTokenMatches, hostUpdaterToken } from '../../utils/host-updates'
import { createServerBackup } from '../../utils/server-backup'
import { serverVersion } from '../../utils/version'

// The host can ask for a backup in the preconfigured bucket. It cannot choose a destination or download an archive.
export default defineEventHandler(async (event) => {
  setHeader(event, 'Cache-Control', 'no-store')
  const { env } = cf(event)
  const token = hostUpdaterToken(env)
  if (env.ZUGOID_HOST_MAINTENANCE !== '1' || !token || !await hostTokenMatches(token, getHeader(event, 'authorization')))
    fail(403, 'host_denied', 'Host maintenance is unavailable')
  if (!env.BACKUPS || !env.FILES || env.FILES === env.BACKUPS || !await serverReady(env.DB))
    fail(409, 'backup_unavailable', 'A separate backup bucket and an initialized Server are required')
  const now = new Date().toISOString()
  const key = `servers/${await getServerId(env.DB)}/zugoid-backup-${now.replaceAll(':', '-')}-${crypto.randomUUID()}.tar`
  const result = await uploadBackupToR2(env.BACKUPS, key, createServerBackup(env, now, serverVersion(env)))
  const stored = await env.BACKUPS.head(key)
  if (!stored || !result.sizeBytes || stored.size !== result.sizeBytes) fail(502, 'backup_incomplete', 'Backup size could not be verified')
  return { ok: true, createdAt: now, sizeBytes: stored.size }
})
