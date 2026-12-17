<script setup lang="ts">
import type { SnapshotStatus } from '~~/shared/snapshots'
import { formatBytes, formatDateTime } from '~~/shared/format'

const props = defineProps<{ serverId: string; local?: boolean }>()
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
      selected.value = ids.value[0] ?? ''
    }
    if (running.value && !disposed) timer = setTimeout(() => refresh(), 4000)
  } catch (cause) { error.value = errorMessage(cause) }
  finally { loading.value = false }
}
onMounted(() => refresh('status', true))
onUnmounted(() => { disposed = true; clearTimeout(timer) })
</script>

<template>
  <div class="mt-5 space-y-3 rounded-lg border border-default bg-elevated p-5">
    <div class="flex items-center gap-2">
      <UIcon name="i-ph-clock-counter-clockwise" class="size-5 text-muted" />
      <h2 class="font-medium text-highlighted">Incremental snapshots</h2>
    </div>
    <p v-if="local" class="text-sm text-muted">Snapshots stay in a dedicated Durable Object on this Server. Download a complete snapshot for off-site recovery. Release records and D1 checkpoints only support rollback on this Server.</p>
    <p v-else class="text-sm text-muted">Weekly snapshots reuse unchanged blocks in the separate R2 bucket. The first snapshot copies all data. You can close this page while the backup runs.</p>
    <p v-if="job" class="text-sm">{{ phases[job.phase] }} · {{ formatBytes(job.added) }} added · {{ formatDateTime(job.createdAt) }}</p>
    <UAlert v-if="error || job?.error" color="error" :title="error || job?.error" />
    <div class="flex flex-wrap gap-2">
      <UButton label="Create snapshot" :loading="!!running" :disabled="loading || !!running" @click="refresh('start')" />
      <UButton label="Rescan storage" color="neutral" variant="outline" :disabled="loading || !!running" @click="refresh('start', false, true)" />
      <UButton v-if="error" label="Refresh" color="neutral" @click="refresh('status', true)" />
    </div>
    <p class="text-xs text-muted">Use Rescan storage after changing live files outside Zugoid. <span v-if="!local">Snapshots stay in the bucket until you prune them.</span></p>
    <form v-if="ids.length" class="flex flex-wrap gap-2" method="post" :action="url" target="_blank">
      <input type="hidden" name="action" value="download">
      <input type="hidden" name="id" :value="selected">
      <USelect v-model="selected" :items="options" aria-label="Snapshot date" class="min-w-52" />
      <UButton type="submit" color="neutral" variant="outline" label="Download snapshot" icon="i-ph-download" />
    </form>
  </div>
</template>
