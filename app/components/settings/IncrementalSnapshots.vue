<script setup lang="ts">
import type { RecoveryStatus, SnapshotStatus } from '~~/shared/snapshots'
import { formatBytes, formatDateTime } from '~~/shared/format'

const props = defineProps<{ serverId: string; local?: boolean; accountRecovery?: boolean }>()
const { api } = useApi()
const url = computed(() => `/api/servers/${encodeURIComponent(props.serverId)}/snapshots`)
const ids = shallowRef<string[]>([])
const selected = ref('')
const job = shallowRef<SnapshotStatus | null>(null)
const loading = ref(true)
const error = ref('')
const phases = { inventory: 'Listing files', files: 'Saving file changes', index: 'Saving the file index', databases: 'Saving Data databases', catalog: 'Saving the Server database', publish: 'Verifying the snapshot', complete: 'Snapshot ready', failed: 'Snapshot failed' }
const running = computed(() => job.value && !['complete', 'failed'].includes(job.value.phase))
const options = computed(() => ids.value.map(value => ({
  value, label: formatDateTime(value.slice(0, 17).replace(/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(\d{3})$/, '$1-$2-$3T$4:$5:$6.$7Z')) + (value.endsWith('-code') ? ' · Release record' : value.endsWith('-core') ? ' · D1 only' : ' · Complete'),
})))
type Inventory = { databases: { storeId: string; tables: string[] }[]; cold: boolean; objects: number; bytes: number }
const recovery = shallowRef<RecoveryStatus | null>(null)
const recovering = computed(() => recovery.value && ['files', 'databases'].includes(recovery.value.phase))
const inventory = shallowRef<Inventory>()
const storeId = ref('')
const choices = computed(() => inventory.value?.databases.map(db => ({ label: db.tables.join(', ') || db.storeId, value: db.storeId })) ?? [])
const confirming = ref(false)
const working = ref(false)
const keyDialog = ref(false)
const recoveryKey = ref('')
async function rotateKey() {
  working.value = true
  error.value = ''
  try {
    const result = await api<{ key: string }>(url.value, { method: 'POST', body: { action: 'rotateKey' }, retry: 0 })
    recoveryKey.value = result.key
  } catch (cause) { keyDialog.value = false; error.value = errorMessage(cause) }
  finally { working.value = false }
}
watch(keyDialog, open => { if (!open) recoveryKey.value = '' })
let recoveryTimer: ReturnType<typeof setTimeout> | undefined
watch(selected, () => { inventory.value = undefined; storeId.value = ''; confirming.value = false })
async function inspect() {
  working.value = true
  error.value = ''
  const id = selected.value
  try {
    const details = await api<Inventory>(url.value, { method: 'POST', body: { action: 'inspect', id } })
    if (id !== selected.value) return
    inventory.value = details
    storeId.value = details.databases[0]?.storeId ?? ''
  } catch (cause) { error.value = errorMessage(cause) }
  finally { working.value = false }
}
async function recover(start = false) {
  clearTimeout(recoveryTimer)
  confirming.value = false
  working.value = true
  if (start) error.value = ''
  try {
    const body = start ? { action: 'recover', id: selected.value, ...(inventory.value?.cold ? {} : { storeId: storeId.value, replace: true }) } : { action: 'recovery' }
    const result = await api<{ recovery: RecoveryStatus | null }>(url.value, { method: 'POST', body, retry: 0 })
    recovery.value = result.recovery
    if (recovering.value && !disposed) recoveryTimer = setTimeout(() => recover(), 4000)
    if (result.recovery?.phase === 'complete') inventory.value = undefined
  } catch (cause) { error.value = errorMessage(cause) }
  finally { working.value = false }
}
let timer: ReturnType<typeof setTimeout> | undefined
let disposed = false
async function refresh(action = 'status', list = false, reconcile = false) {
  clearTimeout(timer)
  error.value = ''
  loading.value = true
  try {
    const response = await api<{ job: SnapshotStatus | null }>(url.value, { method: 'POST', body: { action, reconcile }, retry: 0 })
    job.value = response.job
    if (list || !running.value) {
      let cursor: string | undefined
      const all: string[] = []
      do {
        const page: { ids: string[]; cursor?: string } = await api(url.value, { method: 'POST', body: { action: 'list', cursor } })
        all.push(...page.ids)
        cursor = page.cursor
      } while (cursor && !disposed)
      ids.value = all.sort().reverse()
      if (!ids.value.includes(selected.value)) selected.value = ids.value[0] ?? ''
    }
    if (running.value && !disposed) timer = setTimeout(() => refresh(), 4000)
  } catch (cause) { error.value = errorMessage(cause) }
  finally { loading.value = false }
}
onMounted(() => { void refresh('status', true); void recover() })
onUnmounted(() => { disposed = true; clearTimeout(timer); clearTimeout(recoveryTimer) })
</script>

<template>
  <div class="mt-5 space-y-3 rounded-lg border border-default bg-elevated p-5">
    <div class="flex items-center gap-2">
      <UIcon name="i-ph-clock-counter-clockwise" class="size-5 text-muted" />
      <h2 class="font-medium text-highlighted">Incremental snapshots</h2>
    </div>
    <p v-if="local" class="text-sm text-muted">Snapshots stay in a dedicated Durable Object on this Server. Download a complete snapshot for off-site recovery. Release records and D1 checkpoints only support rollback on this Server.</p>
    <p v-else class="text-sm text-muted">Weekly snapshots reuse unchanged blocks in the separate R2 bucket. The first snapshot copies all data. You can close this page while the backup runs.</p>
    <p v-if="accountRecovery" class="text-sm text-muted">After a complete snapshot, restore through zugoid.com/create with your Cloudflare account. Keep both the R2 backup bucket and the recovery KV namespace. A separate recovery key is optional.</p>
    <p v-if="job" class="text-sm">{{ phases[job.phase] }} · {{ formatBytes(job.added) }} added · {{ formatDateTime(job.createdAt) }}</p>
    <UAlert v-if="error || job?.error" color="error" :title="error || job?.error" />
    <div class="flex flex-wrap gap-2">
      <UButton label="Create snapshot" :loading="!!running" :disabled="loading || !!running" @click="refresh('start')" />
      <UButton v-if="!local" color="neutral" variant="outline" icon="i-ph-key" :disabled="working" @click="keyDialog = true">{{ accountRecovery ? 'Optional recovery key' : 'Server recovery key' }}</UButton>
      <UModal v-model:open="keyDialog" title="Server recovery key" :dismissible="!working" :close="!working" description="Save this key separately from R2. Anyone with the key and backup bucket can recover the entire Server, including encrypted credentials.">
        <template #body>
          <p v-if="!recoveryKey" class="text-sm">Create a key before losing access to this Server. Generating another replaces the previous manual key. It does not disable recovery through your Cloudflare account. You must have signed in within the last ten minutes.</p>
          <div v-else class="space-y-3">
            <p class="text-sm">Save this key in a password manager now. It is shown only once. Use it on zugoid.com/create with your Cloudflare account.</p>
            <code class="block select-all break-all">{{ recoveryKey }}</code>
          </div>
        </template>
        <template #footer>
          <UButton v-if="!recoveryKey" color="warning" :loading="working" @click="rotateKey">Create or replace key</UButton>
          <UButton color="neutral" :disabled="working" @click="keyDialog = false">{{ recoveryKey ? 'Done' : 'Cancel' }}</UButton>
        </template>
      </UModal>
      <UButton label="Rescan storage" color="neutral" variant="outline" :disabled="loading || !!running" @click="refresh('start', false, true)" />
      <UButton v-if="error" label="Refresh" color="neutral" @click="refresh('status', true)" />
    </div>
    <p class="text-xs text-muted">Use Rescan storage after changing live files outside Zugoid. <span v-if="!local">Snapshots stay in the bucket until you prune them.</span></p>
    <form v-if="ids.length" class="flex flex-wrap gap-2" method="post" :action="url" target="_blank">
      <input type="hidden" name="action" value="download">
      <input type="hidden" name="id" :value="selected">
      <USelect v-model="selected" :items="options" aria-label="Snapshot date" class="min-w-52" />
      <UButton type="submit" color="neutral" variant="outline" label="Download snapshot" icon="i-ph-download" />
      <UButton v-if="!/-core$|-code$/.test(selected)" type="button" color="neutral" variant="outline" :disabled="!!recovering || working" @click="inspect">Restore from snapshot</UButton>
    </form>
    <div v-if="inventory" class="space-y-2">
      <p v-if="inventory.cold" class="text-sm">Restore {{ inventory.databases.length }} databases and {{ inventory.objects }} files ({{ formatBytes(inventory.bytes) }}) into this isolated Server.</p>
      <USelect v-else-if="choices.length" v-model="storeId" :items="choices" aria-label="Database to restore" class="w-full" />
      <p v-else class="text-sm">No separate Data databases in this snapshot. Whole Server recovery requires importing the catalog into an empty D1 first.</p>
      <UButton v-if="inventory.cold || storeId" :disabled="!!recovering || working" @click="confirming = true">{{ inventory.cold ? 'Restore files and databases' : 'Restore selected database' }}</UButton>
    </div>
    <UModal v-model:open="confirming" :title="inventory?.cold ? 'Restore this Server?' : 'Replace this database?'" :description="inventory?.cold ? 'Use an isolated Server with an empty files bucket. Keep it offline until recovery completes.' : 'This will replace the selected database with its snapshot. Newer edits will be lost. Pause writes until recovery completes.'">
      <template #footer>
        <UButton color="neutral" variant="outline" label="Cancel" @click="confirming = false" />
        <UButton color="error" :label="inventory?.cold ? 'Start recovery' : 'Replace database'" @click="recover(true)" />
      </template>
    </UModal>
    <div v-if="recovery" class="space-y-1 text-sm">
      <p>{{ recovery.phase === 'complete' ? 'Recovery complete' : recovery.phase === 'failed' ? 'Recovery paused' : 'Restoring ' + recovery.phase }} · {{ recovery.objects }} files · {{ formatBytes(recovery.bytes) }} · {{ recovery.databases }} databases · {{ recovery.parts }} parts</p>
      <p v-if="recovering" class="text-muted">Recovery continues if you close this page.</p>
      <UAlert v-if="recovery.error" color="error" :title="recovery.error" :description="'Select the same snapshot and retry after fixing the cause. Snapshot ' + recovery.id" />
    </div>
  </div>
</template>
