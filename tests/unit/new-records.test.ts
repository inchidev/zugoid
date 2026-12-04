import { describe, expect, it, vi } from 'vitest'
import { useNewRecords } from '../../app/composables/useNewRecords'
import type { DatabaseItemDTO } from '../../shared/types'

function item(id: string, title: string): DatabaseItemDTO {
  return { id, databaseId: 'db', title, values: {}, position: 0, version: 1, createdBy: 'owner', createdAt: '', updatedAt: '' } as DatabaseItemDTO
}
function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail })
  return { promise, resolve, reject }
}

describe('new records', () => {
  it('creates every typed record in order with the database and values it was typed into', async () => {
    const calls: Array<{ databaseId: string; title: string; values: object; done: ReturnType<typeof deferred<DatabaseItemDTO>> }> = []
    const onCreated = vi.fn()
    const onIdle = vi.fn()
    const records = useNewRecords((databaseId, title, values) => {
      const done = deferred<DatabaseItemDTO>()
      calls.push({ databaseId, title, values, done })
      return done.promise
    }, { onCreated, onIdle })

    records.submit('db-1', 'A', { stage: 'glob' })
    records.submit('db-1', 'B')
    // The page may switch view or database while earlier records save.
    const last = records.submit('db-2', 'C')
    expect(records.pending.value.map(record => record.title)).toEqual(['A', 'B', 'C'])

    await vi.waitFor(() => expect(calls).toHaveLength(1))
    calls[0]!.done.resolve(item('a', 'A'))
    await vi.waitFor(() => expect(calls).toHaveLength(2))
    expect(records.pending.value.map(record => record.title)).toEqual(['B', 'C'])
    calls[1]!.done.resolve(item('b', 'B'))
    await vi.waitFor(() => expect(calls).toHaveLength(3))
    calls[2]!.done.resolve(item('c', 'C'))
    await last

    expect(calls.map(({ databaseId, title, values }) => ({ databaseId, title, values }))).toEqual([
      { databaseId: 'db-1', title: 'A', values: { stage: 'glob' } },
      { databaseId: 'db-1', title: 'B', values: {} },
      { databaseId: 'db-2', title: 'C', values: {} },
    ])
    expect(onCreated.mock.calls.map(([databaseId, created]) => [databaseId, created.title])).toEqual([['db-1', 'A'], ['db-1', 'B'], ['db-2', 'C']])
    expect(records.pending.value).toEqual([])
    expect(onIdle).toHaveBeenCalledTimes(1)
  })

  it('keeps a failed record editable and still creates the ones typed after it', async () => {
    const created: string[] = []
    const records = useNewRecords(async (_databaseId, title) => {
      if (title === 'Broken') throw new Error('Conflict')
      created.push(title)
      return item(title, title)
    }, { onCreated: vi.fn() })

    records.submit('db', 'Broken')
    await records.submit('db', 'Next')

    expect(created).toEqual(['Next'])
    expect(records.pending.value).toMatchObject([{ title: 'Broken', saving: false, error: expect.any(Error) }])
    expect(await records.flush()).toBe(false)
    records.discard(records.pending.value[0]!)
    expect(await records.flush()).toBe(true)
  })

  it('creates from a property and carries edits made during the POST onto the saved record', async () => {
    const response = deferred<DatabaseItemDTO>()
    const create = vi.fn(() => response.promise)
    const onCreated = vi.fn()
    const records = useNewRecords(create, { onCreated })
    const key = records.nextKey.value
    const saving = records.submit('db', 'Untitled', { amount: 0 })
    const record = records.pending.value[0]!
    expect(record.key).toEqual(key)
    expect(records.nextKey.value).not.toEqual(key)
    await vi.waitFor(() => expect(create).toHaveBeenCalledWith('db', 'Untitled', { amount: 0 }, expect.any(String)))
    records.update(record, { title: 'Invoice', values: { amount: 12.5, services: ['voyage'], reimbursed: false } })
    records.update(record, { values: { services: ['voyage', 'another'] } })
    const saved = item('one', 'Untitled')
    response.resolve(saved)
    await saving

    expect(onCreated).toHaveBeenCalledWith('db', saved, key, {
      title: 'Invoice', values: { amount: 12.5, services: ['voyage', 'another'], reimbursed: false },
    })
    expect(create).toHaveBeenCalledTimes(1)
    expect(records.pending.value).toEqual([])
  })

  it('replays the original request after an uncertain failure before applying the saved edits', async () => {
    const saved = item('one', 'Untitled')
    const create = vi.fn().mockRejectedValueOnce(new Error('Lost the response')).mockResolvedValueOnce(saved)
    const onCreated = vi.fn()
    const records = useNewRecords(create, { onCreated })
    await records.submit('db', 'Untitled', { amount: 10 })
    const record = records.pending.value[0]!
    records.update(record, { values: { amount: 15 } })
    await records.retry(record)

    expect(create.mock.calls[1]).toEqual(create.mock.calls[0])
    expect(onCreated).toHaveBeenCalledWith('db', saved, record.key, { values: { amount: 15 } })
  })

  it('sends corrected values on retry when validation rejected the original payload', async () => {
    const create = vi.fn().mockRejectedValueOnce({ statusCode: 400 }).mockResolvedValueOnce(item('one', 'Untitled'))
    const records = useNewRecords(create, { onCreated: vi.fn() })
    await records.submit('db', 'Untitled', { email: 'invalid' })
    const record = records.pending.value[0]!
    records.update(record, { values: { email: 'billing@example.test' } })
    await records.retry(record)

    expect(create.mock.calls[1]).toEqual(['db', 'Untitled', { email: 'billing@example.test' }, record.requestId])
  })
})
