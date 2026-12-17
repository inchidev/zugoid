import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { createHash } from 'node:crypto'
import { expect, it } from 'vitest'
import { createTarStream, textEntry } from '../../server/utils/backup-format'
import { verifyUpdateArchive, verifyUpdateSnapshot } from '../../scripts/server-update.mjs'

it('restores the persisted SQL archive and validates file payloads before deployment', async () => {
  const directory = await mkdtemp(resolve(tmpdir(), 'zugoid-archive-test-'))
  const now = new Date()
  const fileBytes = 'private attachment'
  const schema = ['server', 'server_identity', 'auth_users', 'auth_accounts', 'users', 'roles', 'channels', 'messages'].map(name => `CREATE TABLE ${name}(id TEXT PRIMARY KEY); INSERT INTO ${name} VALUES('server-id');`).join('\n') + "CREATE TABLE server_schema(version TEXT);INSERT INTO server_schema VALUES('server-v2');"
  async function archive(etag: string) {
    const entries = [
      textEntry('database/000000-schema.sql', schema, now),
      textEntry('r2/00000001.json', JSON.stringify({ key: 'private/file', size: Buffer.byteLength(fileBytes), etag }), now),
      textEntry('r2/00000001.bin', fileBytes, now),
      textEntry('summary.json', JSON.stringify({ r2Objects: 1 }), now),
    ]
    const bytes = Buffer.from(await new Response(createTarStream((async function* () { yield* entries })())).arrayBuffer())
    const path = resolve(directory, 'backup.tar'); await writeFile(path, bytes)
    return { path, receipt: { sizeBytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') } }
  }
  try {
    let a = await archive(createHash('md5').update(fileBytes).digest('hex'))
    const proof = await verifyUpdateArchive(a.path, a.receipt, 'server-id')
    expect(proof.objects).toEqual([expect.objectContaining({ key: 'private/file', size: fileBytes.length })])
    expect(proof.fingerprints.some((t: { name: string }) => t.name === 'auth_users')).toBe(true)
    await expect(verifyUpdateArchive(a.path, a.receipt, 'foreign-server')).rejects.toThrow()
    await expect(verifyUpdateArchive(a.path, { ...a.receipt, sha256: '0'.repeat(64) }, 'server-id')).rejects.toThrow()
    a = await archive('0'.repeat(32))
    await expect(verifyUpdateArchive(a.path, a.receipt, 'server-id')).rejects.toThrow()
  } finally { await rm(directory, { recursive: true, force: true }) }
})

it('the Build verifies the stored incremental manifest and never downloads a substituted TAR', async () => {
  const createdAt = new Date().toISOString()
  const job = { id: 'request', serverId: 'server', targetVersion: '1.1.0', createdAt }
  const id = '20261217010000000-' + crypto.randomUUID() + '-core'
  const checkpoint = { scope: 'core', requestId: job.id, serverId: job.serverId, sourceVersion: '1.0.0', targetVersion: job.targetVersion }
  const payload = JSON.stringify({ format: 1, id, createdAt, version: '1.0.0', serverId: job.serverId, update: { ...checkpoint, requestedAt: createdAt },
    core: { pages: [], tail: ['a'.repeat(64)] }, files: [], databases: [] })
  const bytes = JSON.stringify({ payload, mac: 'b'.repeat(43) + '=' })
  const receipt = { format: 'incremental-v1', scope: 'core', key: 'servers/server/incremental/v1/snapshots/' + id + '.json', createdAt,
    sizeBytes: Buffer.byteLength(bytes), sha256: createHash('sha256').update(bytes).digest('hex') }
  const reads: string[] = []
  const verify = (changes = {}, proof = checkpoint) => verifyUpdateSnapshot(job, { ...receipt, ...changes }, '1.0.0',
    async (key: string) => { reads.push(key); return new Response(bytes) }, async () => proof)
  await expect(verify()).resolves.toMatchObject({ verified: true })
  await expect(verify({ key: 'servers/server/pre-update/request/archive.tar' })).rejects.toThrow()
  expect(reads).toEqual([receipt.key])
  await expect(verify({ sha256: 'f'.repeat(64) })).rejects.toThrow()
  await expect(verify({}, { ...checkpoint, requestId: 'another' })).rejects.toThrow()
})
