<script setup lang="ts">
import { useQuery } from '@tanstack/vue-query'
import type { SavedItem } from '~~/shared/saved-items'

definePageMeta({ layout: 'server', middleware: ['auth'] })
const { serverId } = useServer()
const { activeSpace, switchTo } = useSpaces(() => serverId.value || '')
const session = useSessionStore()
const { api } = useApi()
const toast = useToast()
const { change } = useSavedItems()
const route = useRoute()
const kindFilter = computed(() => {
  const value = typeof route.query.kind === 'string' ? route.query.kind : 'all'
  return value === 'message' || value === 'task' || value === 'item' ? value : 'all'
})
const page = ref(1)
const removing = ref<string>()
const names = { message: 'Message', task: 'Task', item: 'Page' }
const icons = { message: 'i-ph-chat-circle', task: 'i-ph-kanban', item: 'i-ph-file-text' }
const saved = useQuery({
  queryKey: computed(() => ['saved-items', serverId.value, session.user?.id, page.value]),
  queryFn: () => api<{ items: SavedItem[]; hasMore: boolean }>('/api/saved', { query: { page: page.value } }),
  enabled: computed(() => Boolean(session.user && serverId.value)),
})
const visibleItems = computed(() => {
  const items = saved.data.value?.items ?? []
  return kindFilter.value === 'all' ? items : items.filter(item => item.kind === kindFilter.value)
})
const headerTitle = computed(() => kindFilter.value === 'all' ? 'Saved' : `Saved · ${names[kindFilter.value]}s`)

function open(event: MouseEvent, resource: NonNullable<SavedItem['resource']>) {
  if (!activeSpace.value || activeSpace.value.id === resource.spaceId || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
  event.preventDefault()
  switchTo(resource.spaceId, resource.path)
}

async function remove(item: SavedItem) {
  if (removing.value) return
  removing.value = item.id
  try {
    await change({ id: item.id, kind: item.kind }, true)
    if (page.value > 1 && !saved.data.value?.items.length) page.value--
  }
  catch (error) { toast.add({ title: errorMessage(error), color: 'error' }) }
  finally { removing.value = undefined }
}
</script>

<template>
  <div class="flex h-full min-h-0 flex-col">
    <LayoutPageHeader :title="headerTitle" icon="i-ph-bookmark-simple" />
    <main class="min-h-0 flex-1 overflow-y-auto p-4 sm:p-8">
      <div class="mx-auto max-w-3xl">
        <LayoutSkeleton v-if="saved.isPending.value" variant="nav" :rows="4" />
        <LayoutLoadError v-else-if="saved.isError.value" message="Saved items did not load." :retry="saved.refetch" />
        <LayoutEmptyState
          v-else-if="!visibleItems.length"
          icon="i-ph-bookmark-simple"
          :title="kindFilter === 'all' ? 'Nothing saved yet' : `No saved ${names[kindFilter].toLowerCase()}s`"
          description="Save messages, tasks and pages to find them here."
        />
        <ul v-else class="divide-y divide-default">
          <li v-for="item in visibleItems" :key="`${item.kind}:${item.id}`" class="flex min-h-14 items-center gap-2">
            <NuxtLink v-if="item.resource" :to="item.resource.path" class="group flex min-h-12 min-w-0 flex-1 items-center gap-3 rounded-md px-2 hover:bg-elevated" @click="open($event, item.resource)">
              <UIcon :name="icons[item.kind]" class="size-5 shrink-0 text-muted" />
              <span class="min-w-0">
                <span class="block truncate text-sm font-medium text-highlighted">{{ item.resource.title }}</span>
                <span class="block text-xs text-muted">{{ names[item.kind] }}</span>
              </span>
            </NuxtLink>
            <span v-else class="min-w-0 flex-1 px-2 text-sm text-muted">{{ names[item.kind] }} unavailable</span>
            <UButton color="neutral" variant="ghost" icon="i-ph-x" :aria-label="`Remove saved ${names[item.kind].toLowerCase()}`" :loading="removing === item.id" @click="remove(item)" />
          </li>
        </ul>
        <div v-if="page > 1 || saved.data.value?.hasMore" class="mt-4 flex justify-between">
          <UButton label="Previous" color="neutral" variant="outline" :disabled="page === 1" @click="page--" />
          <UButton label="Next" color="neutral" variant="outline" :disabled="!saved.data.value?.hasMore" @click="page++" />
        </div>
      </div>
    </main>
  </div>
</template>
