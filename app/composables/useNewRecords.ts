import { ref, shallowReactive, shallowRef } from 'vue'
import type { DatabaseValue } from '~~/shared/database'
import { newId } from '~~/shared/ids'
import type { DatabaseItemDTO } from '~~/shared/types'

type Values = Record<string, DatabaseValue>
type RecordData = { title: string; values: Values }
type RecordPatch = Partial<RecordData>
type PendingRecord = RecordData & {
  key: number
  databaseId: string
  requestId: string
  attempt: RecordData | null
  saving: boolean
  error: unknown
}

/**
 * Create rows in the order they were started. Inputs stay editable while a POST
 * runs, and changes made since that request become edits on the saved record.
 */
export function useNewRecords(
  create: (databaseId: string, title: string, values: Values, requestId: string) => Promise<DatabaseItemDTO>,
  handlers: {
    onCreated: (databaseId: string, item: DatabaseItemDTO, key: number, patch: RecordPatch) => void
    onIdle?: () => void
  },
) {
  const pending = shallowRef<PendingRecord[]>([])
  const nextKey = ref(0)
  let queue: Promise<void> = Promise.resolve()

  function discard(record: PendingRecord) {
    if (!record.saving) pending.value = pending.value.filter(entry => entry.key !== record.key)
  }

  async function run(record: PendingRecord) {
    const sent = record.attempt ??= { title: record.title, values: record.values }
    try {
      const item = await create(record.databaseId, sent.title, sent.values, record.requestId)
      const patch: RecordPatch = {}
      if (record.title !== sent.title) patch.title = record.title
      const changedValues = Object.entries(record.values).filter(([key, value]) => sent.values[key] !== value)
      if (changedValues.length) patch.values = Object.fromEntries(changedValues)
      handlers.onCreated(record.databaseId, item, record.key, patch)
    }
    catch (error) {
      const response = error as { status?: number; statusCode?: number; data?: { error?: { code?: string } } }
      const status = response?.statusCode ?? response?.status
      // Validation failed before the insert. A corrected row can send a new
      // payload; an ambiguous failure must replay the exact original request.
      if (status === 400 || status === 422 || response?.data?.error?.code === 'schema_changed') record.attempt = null
      record.error = error
    }
    finally {
      record.saving = false
      if (!record.error) discard(record)
      if (!pending.value.some(entry => entry.saving)) handlers.onIdle?.()
    }
  }

  function enqueue(record: PendingRecord) {
    record.error = null
    record.saving = true
    queue = queue.then(() => run(record))
    return queue
  }

  function submit(databaseId: string, title: string, values: Values = {}): Promise<void> {
    const record = shallowReactive<PendingRecord>({ key: nextKey.value++, databaseId, title, values, requestId: newId(), attempt: null, saving: false, error: null })
    pending.value = [...pending.value, record]
    return enqueue(record)
  }

  function update(record: PendingRecord, patch: RecordPatch) {
    if (patch.title !== undefined) record.title = patch.title
    if (patch.values) record.values = { ...record.values, ...patch.values }
  }

  function retry(record: PendingRecord) {
    if (!record.saving) return enqueue(record)
  }

  async function flush() {
    await queue
    return !pending.value.length
  }

  return { pending, nextKey, submit, update, retry, discard, flush }
}
