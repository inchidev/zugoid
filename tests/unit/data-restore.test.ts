import { expect, it, vi } from 'vitest'
import { DataDurableObject } from '../../workers/data-do'
import { archiveDatabases } from '../../shared/data-archive'
import { archiveKey, signPart, verifyPart } from '../../shared/data-archive-signature'

vi.mock('cloudflare:workers', () => ({ DurableObject: class {
  constructor(protected ctx: unknown, protected env: unknown) {}
} }))

it('binds snapshot parts to the Server secret, export and exact position', async () => {
  const secret = await archiveKey('local-fixture')
  const signed = await signPart(secret, 'assets', 7, '模型')
  expect(await verifyPart(secret, 'assets', 7, signed)).toBe(true)
  expect(await verifyPart(secret, 'assets', 6, signed)).toBe(false)
  expect(await verifyPart(secret, 'orders', 7, signed)).toBe(false)
  expect(await verifyPart(await archiveKey('new-secret'), 'assets', 7, signed)).toBe(false)
  expect(await verifyPart(secret, 'assets', 7, { ...signed, payload: 'changed' })).toBe(false)
})

it('rejects incomplete and unrelated archives before any upload', async () => {
  for (const source of [new Blob(), new Blob(['incomplete']), new Blob([new Uint8Array(4096)])]) {
    await expect(archiveDatabases(source)).rejects.toThrow('complete Zugoid TAR')
  }
})

it.each(['active', 'missing', 'renewed', 'wrong-object', 'retired'])('cleans up only expired inactive copies (%s)', async scenario => {
  const kv = new Map<string, unknown>()
  const key = 'copy:archive:object'
  const storage = {
    kv: { get: kv.get.bind(kv), put: kv.set.bind(kv), delete: kv.delete.bind(kv) },
    deleteAll: vi.fn(), setAlarm: vi.fn(),
  }
  const first = vi.fn(async () => {
    if (scenario === 'renewed') kv.set('recovery', { storeId: 'assets', key, expires: Date.now() + 1000 })
    return scenario === 'missing' ? null : { storage_key: scenario === 'active' ? key : 'next' }
  })
  const db = new DataDurableObject({ storage, id: scenario === 'wrong-object' ? 'other' : key } as never, {
    DATA_DO: { idFromName: (name: string) => name },
    DB: { withSession: () => ({ prepare: () => ({ bind: () => ({ first }) }) }) },
  } as never)
  kv.set('next', 10)
  expect(await db.progress('assets', key)).toBe(10)
  expect(storage.setAlarm).toHaveBeenCalledOnce()
  await db.alarm()
  expect(storage.deleteAll).not.toHaveBeenCalled()
  kv.set('recovery', { storeId: 'assets', key, expires: 1 })
  await db.alarm()
  expect(storage.deleteAll).toHaveBeenCalledTimes(scenario === 'retired' ? 1 : 0)
})
