import { archiveKey, signPart } from '../../shared/data-archive-signature'
import { beforeEach, expect, it, vi } from 'vitest'
import { emptyUpdateRecord, type ServerUpdateRecord, type SnapshotUpdate } from '../../shared/server-updates'

const state = vi.hoisted(() => ({ record: null as unknown as ServerUpdateRecord, revision: 0, version: '0.3.1', upload: vi.fn(), verify: vi.fn() }))
vi.mock('../../server/utils/server-updates', () => ({
  updateStorage: () => ({
    read: async () => ({ value: structuredClone(state.record), revision: state.revision }),
    write: async (value: ServerUpdateRecord, revision: number | null) => { if (revision !== state.revision) return false; state.record = structuredClone(value); state.revision++; return true },
  }),
  serverDeployment: async () => ({ accountId: 'a'.repeat(32), workerName: 'zugoid-server', site: 'https://zugoid.com', origin: 'https://server.example' }),
}))
vi.mock('../../shared/server-id', () => ({ getServerId: async () => 'server-id' }))
vi.mock('../../server/utils/version', () => ({ serverVersion: () => state.version }))
vi.mock('../../server/utils/db', () => ({ ensureMigrated: async () => true }))
vi.mock('../../server/utils/cloudflare-account-access', () => ({ cloudflareAccessToken: async () => ({ token: 'cf-token', accountId: 'a'.repeat(32) }) }))
vi.mock('../../packages/deployment-core/src/installer', () => ({ updateZugoid: (...args: unknown[]) => state.upload(...args) }))
vi.mock('../../packages/deployment-core/src/release', () => ({ verifyPublishedRelease: (...args: unknown[]) => state.verify(...args) }))
const { advanceSelfUpdate } = await import('../../server/utils/server-self-update')
const backups = new Map<string, Uint8Array<ArrayBuffer>>()
const start = vi.fn(async (update: SnapshotUpdate) => {
  const id = 'snapshot-id'
  const signed = await signPart(await archiveKey('secret'), 'snapshot:server-id:' + id, -2,
    JSON.stringify({ format: 1, id, serverId: update.serverId, version: state.version, createdAt: update.requestedAt, update }))
  backups.set('servers/server-id/incremental/v1/snapshots/' + id + '.json', new TextEncoder().encode(JSON.stringify(signed)))
  return { id, phase: 'complete' } as { id: string; phase: string }
})
const env = {
  DB: { prepare: () => ({ bind: () => ({ first: async () => null }) }) },
  AUTH_SECRET: 'secret',
  SERVER_DO: { getByName: () => ({ startUpdateSnapshot: start }) },
  BACKUPS: { get: async (key: string) => backups.has(key) ? new Response(backups.get(key)) : null },
} as never
const counters = new Map<string, number>()
const runner = { attempts: { get: async (key: string) => counters.get(key), put: async (key: string, value: number) => { counters.set(key, value) } }, watchdog: vi.fn(async () => {}) }
beforeEach(() => {
  counters.clear(); backups.clear(); state.revision = 0; state.version = '0.3.1'; state.upload.mockReset(); state.verify.mockReset()
  const now = new Date().toISOString()
  state.record = { ...emptyUpdateRecord(), backupToken: 'b'.repeat(64), job: { id: '11111111-1111-4111-8111-111111111111', serverId: 'server-id', requestedBy: 'owner', sourceVersion: '0.3.1', targetVersion: '0.3.2', stage: 'backing_up', buildId: 'server-run', createdAt: now, updatedAt: now, backup: null, error: null } }
})

it('backs up, uploads and lets the new version finish the job', async () => {
  expect(await advanceSelfUpdate(env, runner)).toBe(0)
  expect(state.verify).toHaveBeenCalledWith('0.3.2')
  expect(state.record.job).toMatchObject({ stage: 'updating', backup: { verified: true, destination: 'bucket' } })
  expect(await advanceSelfUpdate(env, runner)).toBe(15_000)
  expect(runner.watchdog).toHaveBeenCalled()
  expect(state.upload).toHaveBeenCalledWith('cf-token', { accountId: 'a'.repeat(32), workerName: 'zugoid-server', targetVersion: '0.3.2' }, { verify: false })
  expect(state.record.job?.stage).toBe('verifying')
  // The old code keeps waiting; the new version completes and clears the capability.
  expect(await advanceSelfUpdate(env, runner)).toBe(15_000)
  state.version = '0.3.2'
  expect(await advanceSelfUpdate(env, runner)).toBeNull()
  expect(state.record).toMatchObject({ job: { stage: 'complete', error: null }, backupToken: null })
})

it('stops before deployment when the release cannot be verified', async () => {
  state.verify.mockRejectedValue(new Error('The release manifest checksum did not match'))
  expect(await advanceSelfUpdate(env, runner)).toBeNull()
  expect(state.record.job).toMatchObject({ stage: 'failed', error: 'The release manifest checksum did not match' })
  expect(state.upload).not.toHaveBeenCalled()
})

it('asks for attention after a failed upload and never runs installer jobs', async () => {
  expect(await advanceSelfUpdate(env, runner)).toBe(0)
  state.upload.mockRejectedValue(new Error('Cloudflare upload failed'))
  expect(await advanceSelfUpdate(env, runner)).toBeNull()
  expect(state.record.job).toMatchObject({ stage: 'attention', error: 'Cloudflare upload failed' })
  state.record.job = { ...state.record.job!, stage: 'updating', buildId: '22222222-2222-4222-8222-222222222222' }
  expect(await advanceSelfUpdate(env, runner)).toBeNull()
  expect(state.upload).toHaveBeenCalledTimes(1)
})

it.each([
  ['code', 'a', 'b'],
  ['core', 'c', 'b'],
  ['full', 'a', 'c'],
  ['full', 'bad', 'b'],
])('selects %s using both verified release contracts (%s, %s)', async (scope, core, storage) => {
  const release = (core: string, storage: string) => ({ checksum: 'f'.repeat(64), storage: { version: 1, core: core.repeat(64), storage: storage.repeat(64) } })
  state.verify.mockResolvedValueOnce(release('a', 'b')).mockResolvedValueOnce(release(core, storage))
  expect(await advanceSelfUpdate(env, runner)).toBe(0)
  expect(state.verify).toHaveBeenCalledWith('0.3.1')
  expect(state.record.job?.backup).toMatchObject({ scope, verified: true })
})

it('falls back to full when the old manifest cannot be verified', async () => {
  state.verify.mockResolvedValueOnce({ storage: { version: 1, core: 'a'.repeat(64), storage: 'b'.repeat(64) } }).mockRejectedValueOnce(new Error('missing'))
  expect(await advanceSelfUpdate(env, runner)).toBe(0)
  expect(state.record.job?.backup?.scope).toBe('full')
})

it('waits through alarms and rejects a changed root before upload', async () => {
  start.mockResolvedValueOnce({ id: 'pending', phase: 'files' })
  expect(await advanceSelfUpdate(env, runner)).toBe(5000)
  expect(state.record.job?.stage).toBe('backing_up')
  expect(await advanceSelfUpdate(env, runner)).toBe(0)
  expect(state.verify).toHaveBeenCalledTimes(1)
  backups.set(state.record.job!.backup!.key, new Uint8Array([1]))
  expect(await advanceSelfUpdate(env, runner)).toBeNull()
  expect(state.upload).not.toHaveBeenCalled()
})

it('stops on a failed snapshot without attempting a TAR', async () => {
  start.mockResolvedValueOnce({ id: 'broken', phase: 'failed' })
  expect(await advanceSelfUpdate(env, runner)).toBeNull()
  expect(state.record.job?.stage).toBe('failed')
  expect(state.upload).not.toHaveBeenCalled()
})
