import { sha256 } from '@noble/hashes/sha2.js'
import { z } from 'zod'
import { changeUpdateRecord } from '../../../../../shared/server-updates'
import { getServerId } from '../../../../../shared/server-id'
import { cf, fail } from '../../../../utils/cf'
import { updateSnapshot } from '../../../../utils/update-snapshot'
import { updateStorage } from '../../../../utils/server-updates'
import { parseBody } from '../../../../utils/validate'

/** One-job capability: starts or polls an incremental snapshot but never returns its contents. Used by the legacy Build or the official installer. */
export default defineEventHandler(async (event) => {
  setHeader(event, 'Cache-Control', 'no-store')
  const { env } = cf(event)
  const serverId = getRouterParam(event, 'id')!
  if (serverId !== await getServerId(env.DB)) fail(404, 'not_found', 'Server not found')
  const body = parseBody(z.object({ requestId: z.string().uuid(), buildId: z.string().uuid(), checkpointVersion: z.number().optional() }), await readBody(event))
  const store = updateStorage(env, serverId)
  const token = getHeader(event, 'authorization')?.replace(/^Bearer /, '') || ''
  if (!/^[a-f0-9]{64}$/.test(token)) fail(403, 'invalid_update_capability', 'Invalid update capability')
  const { value } = await store.read()
  const expected = value.backupToken
  const a = sha256(new TextEncoder().encode(token)), b = sha256(new TextEncoder().encode(expected || ''))
  let mismatch = 0
  for (let i = 0; i < a.length; i++) mismatch |= a[i]! ^ b[i]!
  if (!expected || mismatch || value.job?.id !== body.requestId || value.job.buildId !== body.buildId || value.job.stage !== 'backing_up') fail(403, 'invalid_update_capability', 'Invalid update capability')
  if (!env.BACKUPS || body.checkpointVersion !== 3) fail(409, 'snapshot_required', 'Use the current installer for incremental updates.')
  if (value.job.backup) fail(409, 'backup_in_progress', 'This update already has a snapshot')
  try {
    const result = await updateSnapshot(env, value.job)
    if (!result) return { pending: true }
    const { backup } = result
    await changeUpdateRecord(store, record => {
      if (record.job?.id !== body.requestId || record.job.createdAt !== value.job!.createdAt || record.job.buildId !== body.buildId ||
          record.job.stage !== 'backing_up' || record.backupToken !== expected || record.job.backup)
        throw new Error('Update request changed during backup')
      record.job.backup = backup
      record.job.updatedAt = new Date().toISOString()
      record.backupBusy = false
    })
    return { backup }
  } catch {
    fail(502, 'update_backup_failed', 'The incremental snapshot did not complete. The Worker has not been updated.')
  }
})
