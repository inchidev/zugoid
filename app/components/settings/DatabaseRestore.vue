<script setup lang="ts">
import { archiveBatch, archiveDatabases, type ArchiveDatabase, type RestoreStatus } from '~~/shared/data-archive'
import { formatBytes, formatDateTime } from '~~/shared/format'

const props = defineProps<{ serverId: string }>()
const { api } = useApi()
const picker = useTemplateRef<HTMLInputElement>('picker')
const file = shallowRef<File>()
const databases = shallowRef<ArchiveDatabase[]>([])
const selection = ref('')
const database = computed(() => databases.value.find(db => db.archive === selection.value))
const options = computed(() => databases.value.map(db => ({ value: db.archive, label: db.tables.join(', ') || db.storeId })))
const busy = ref(false)
const confirm = ref(false)
const error = ref('')
const status = ref<RestoreStatus>()
const completed = ref<string[]>([])

async function choose(event: Event) {
  const input = event.target as HTMLInputElement
  const source = input.files?.[0]
  if (!source) return
  input.value = ''
  file.value = source
  databases.value = []
  completed.value = []
  selection.value = ''
  status.value = undefined
  error.value = ''
  busy.value = true
  try {
    const list = await archiveDatabases(source)
    if (!list.length) throw new Error('This archive contains no Data databases.')
    if (list.some(db => db.serverId !== props.serverId)) throw new Error('Choose a backup from this Server.')
    databases.value = list
    selection.value = list[0]!.archive
  } catch (e) { error.value = errorMessage(e) }
  finally { busy.value = false }
}

async function restore(replace = false) {
  const db = database.value
  const source = file.value
  if (!db || !source || busy.value) return
  confirm.value = false
  busy.value = true
  error.value = ''
  const request = (action: string, fields: Record<string, unknown> = {}) => api<RestoreStatus>(`/api/servers/${props.serverId}/restore-data`, {
    method: 'POST', body: { action, archive: db.archive, ticket: db.ticket, replace, ...fields },
  })
  try {
    const initial = replace ? status.value! : await request('inspect')
    status.value = initial
    if (initial.live && !replace && !initial.done) { confirm.value = true; return }
    const { target } = initial
    while (!status.value.done && status.value.next < db.offsets.length - 1) {
      const first = status.value.next
      const parts = await archiveBatch(source, db, first)
      status.value = await request('upload', { first, parts, target })
      if (status.value.next <= first) throw new Error('Recovery paused. Retry with this archive.')
    }
    if (!status.value.done) status.value = await request('activate', { target })
    if (status.value.done) completed.value.push(db.archive)
  } catch (e) { error.value = errorMessage(e) }
  finally { busy.value = false }
}
</script>

<template>
  <div class="mt-5 space-y-4 rounded-lg border border-default bg-elevated p-5">
    <div class="flex items-start gap-3">
      <div class="flex size-10 shrink-0 items-center justify-center rounded-lg bg-accented text-muted">
        <UIcon name="i-ph-database" class="size-5" />
      </div>
      <div>
        <p class="font-medium text-highlighted">Restore a database</p>
        <p class="mt-1 text-sm leading-6 text-muted">Choose a Server backup on this device. Only the selected database and its tables are uploaded. Pause edits to that database until recovery finishes.</p>
      </div>
    </div>
    <div class="flex flex-wrap items-center gap-3">
      <input ref="picker" hidden type="file" accept=".tar,application/x-tar" @change="choose">
      <UButton label="Choose TAR" color="neutral" variant="outline" :disabled="busy" @click="picker?.click()" />
      <span class="truncate text-sm text-muted">{{ file?.name }}</span>
    </div>
    <template v-if="database">
      <UFormField label="Database and tables" :help="formatDateTime(database.createdAt) + ' · ' + formatBytes(database.bytes)">
        <USelect v-model="selection" :items="options" class="w-full" :disabled="busy" @update:model-value="status = undefined; error = ''" />
      </UFormField>
      <UProgress v-if="busy && status" :model-value="status.next" :max="database.offsets.length - 1" aria-label="Database recovery" />
      <UAlert v-if="completed.includes(selection)" color="success" variant="subtle" title="Database restored" />
      <UButton v-else :label="error ? 'Retry restore' : 'Restore database'" :loading="busy" @click="restore()" />
    </template>
    <UAlert v-if="error" color="error" variant="subtle" :title="error" />
    <UModal v-model:open="confirm" title="Replace this database?" :description="`This replaces records in ${database?.tables.join(', ')} with the backup from ${database ? formatDateTime(database.createdAt) : ''}. Newer edits will be lost. Other databases, pages and files stay as they are.`">
      <template #footer>
        <UButton color="neutral" variant="outline" label="Cancel" @click="confirm = false" />
        <UButton color="error" label="Replace database" @click="restore(true)" />
      </template>
    </UModal>
  </div>
</template>
