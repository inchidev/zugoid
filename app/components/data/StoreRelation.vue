<script setup lang="ts">
import { useQuery } from '@tanstack/vue-query'
import { refDebounced } from '@vueuse/core'
import type { StorePage, StoreCell } from '~~/shared/data-store'

const props = defineProps<{ url: string; target: string; labels: Record<string, string> }>()
const value = defineModel<StoreCell>()
const { api } = useApi()
const search = ref('')
const prefix = refDebounced(search, 200)
const lookup = useQuery({
  queryKey: computed(() => ['store', props.url, 'lookup', props.target, prefix.value]),
  queryFn: () => api<StorePage>(props.url, { query: { table: props.target, prefix: prefix.value, sort: 'title', direction: 'asc' } }),
})
const chosen = ref<{ value: string; label: string }>()
const choices = computed(() => {
  const options = (lookup.data.value?.rows ?? []).map(row => ({ label: row.title, value: row.id }))
  if (typeof value.value === 'string' && !options.some(item => item.value === value.value)) {
    options.unshift({ value: value.value, label: chosen.value?.label ?? props.labels[value.value] ?? value.value })
  }
  return [{ label: 'No link', value: 'none' }, ...options]
})
function select(id: string) {
  chosen.value = choices.value.find(item => item.value === id)
  value.value = id === 'none' ? null : id
}
</script>

<template>
  <USelectMenu v-model:search-term="search" :model-value="typeof value === 'string' ? value : 'none'" :items="choices" value-key="value" ignore-filter :loading="lookup.isFetching.value" class="w-full" @update:model-value="select" />
  <LayoutLoadError v-if="lookup.error.value" inline message="Linked rows did not load." :retry="lookup.refetch" />
</template>
