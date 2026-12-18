import type { BackupDestinationDTO } from '../../../../shared/backups'
import { authSecret } from '../../../utils/auth-config'
import { backupDestinationDto, loadBackupDestination } from '../../../utils/backup-destination'
import { cf, fail } from '../../../utils/cf'
import { requireMember } from '../../../utils/guards'

export default defineEventHandler(async (event): Promise<{ destination: BackupDestinationDTO }> => {
  setHeader(event, 'Cache-Control', 'no-store')
  const serverId = getRouterParam(event, 'id')!
  const member = await requireMember(event, serverId)
  if (!member.isOwner) fail(403, 'forbidden', 'Only the owner can manage backup destinations')
  const { env } = cf(event)
  const serverSecret = authSecret(env, getRequestURL(event).origin)
  return { destination: { ...backupDestinationDto(await loadBackupDestination(env, serverSecret)), accountRecovery: Boolean(env.BACKUPS && env.RECOVERY_KEYS), localSnapshots: Boolean(!env.BACKUPS && !env.FILES && env.TICKETS && env.AUTH_SECRET && env.SERVER_DO), incremental: Boolean(env.BACKUPS && env.AUTH_SECRET && env.SERVER_DO) } }
})
