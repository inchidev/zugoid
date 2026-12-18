<script setup lang="ts">
import { useQuery } from '@tanstack/vue-query'
import type { GadgetRuntimeDTO } from '~~/shared/gadgets'

const props = defineProps<{ appId: string }>()
const { api } = useApi()
const { serverId } = useServer()
const runtime = useQuery({
  queryKey: computed(() => ['embedded-app', serverId.value, props.appId]),
  queryFn: () => api<GadgetRuntimeDTO>(`/api/gadgets/${encodeURIComponent(props.appId)}/runtime`),
})
const endpoint = computed(() => runtime.data.value?.web
  ? `/api/gadgets/${encodeURIComponent(props.appId)}/${runtime.data.value.spec.release ? 'run' : 'web'}?version=${runtime.data.value.gadget.version}`
  : '')
const refresh = ref(0)
</script>

<template>
  <div v-if="runtime.isPending.value" class="p-3"><LayoutSkeleton variant="document" /></div>
  <p v-else-if="runtime.error.value" class="px-3 pb-3 text-sm text-muted">This app is unavailable.</p>
  <UButton v-else-if="runtime.data.value?.spec.release?.gameOnly" :to="{ path: '/apps', query: { app: appId } }" :label="runtime.data.value.gadget.name" />
  <div v-else-if="endpoint && runtime.data.value" class="min-w-0">
    <div class="flex items-center justify-between border-b border-default px-3 py-1">
      <h3 class="text-sm font-medium">{{ runtime.data.value.gadget.name }}</h3>
      <UButton label="Refresh" icon="i-ph-arrow-clockwise" variant="ghost" color="neutral" size="xs" @click="refresh++" />
    </div>
    <div class="h-[46rem] max-h-[85dvh]">
      <AppsWebFrame :key="`${endpoint}:${refresh}`" :endpoint="endpoint" :title="runtime.data.value.gadget.name" />
    </div>
  </div>
  <p v-else class="px-3 pb-3 text-sm text-muted">Open this app in Apps.</p>
</template>
