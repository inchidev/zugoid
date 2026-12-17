import type { UpdateCheckpoint } from '../../shared/server-updates'
import { fileStorage } from '../../shared/file-storage'
import type { ZugoidEnv } from '../../workers/env'
import { createStorageBackup } from '../../shared/storage-backup'
export function createServerBackup(env: ZugoidEnv, createdAt: string, version: string, checkpoint?: UpdateCheckpoint) {
  return createStorageBackup(env.DB, checkpoint ? undefined : fileStorage(env), createdAt, version, env.DATA_DO, env.AUTH_SECRET, checkpoint)
}
