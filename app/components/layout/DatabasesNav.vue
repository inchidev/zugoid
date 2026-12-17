<script setup lang="ts">
import { useQuery, useQueryClient } from '@tanstack/vue-query'
import { databasePath, documentPath } from '~~/shared/paths'
import { Permission } from '~~/shared/permissions'
import type { DataResourcesDTO } from '~~/shared/types'

const props = defineProps<{ serverId: string }>()
const route = useRoute()
const { api } = useApi()
const nav = useNavActions()
const { can } = useRoleGrants()
const qc = useQueryClient()
const toast = useToast()

const draggingItemId = useState<string | null>('data-tree-drag-id', () => null)
const rootDropActive = ref(false)

const archived = computed(() => route.path === '/databases' && route.query.archived === '1')
const resourcesQ = useQuery({
  queryKey: computed(() => ['data-resources', props.serverId]),
  queryFn: () => api<DataResourcesDTO>(`/api/servers/${props.serverId}/data-resources`),
  enabled: computed(() => Boolean(props.serverId)),
  refetchInterval: 10_000,
})
const databases = computed(() => {
  const list = resourcesQ.data.value?.databases ?? []
  return list.filter(database => Boolean(database.archivedAt) === archived.value)
})
const hasArchivedDatabases = computed(() => resourcesQ.data.value?.databases.some(database => database.archivedAt))
const items = computed(() => resourcesQ.data.value?.items ?? [])
const hasRootPages = computed(() => items.value.some(item => item.parentId === null && !item.databaseId && item.kind === 'page'))
const hasRootCanvases = computed(() => items.value.some(item => item.parentId === null && !item.databaseId && item.kind === 'canvas'))
const draggingNestedItem = computed(() => {
  if (!draggingItemId.value || !can(Permission.manageDatabases)) return null
  const found = items.value.find(item => item.id === draggingItemId.value)
  return found && found.parentId ? found : null
})

async function dropToRoot(event: DragEvent) {
  event.preventDefault()
  rootDropActive.value = false
  const item = draggingNestedItem.value
  draggingItemId.value = null
  if (!item) return
  try {
    await api(`/api/items/${item.id}/move`, {
      method: 'POST',
      body: { version: item.version, parentId: null },
    })
    await Promise.all([
      qc.invalidateQueries({ queryKey: ['data-resources'] }),
      qc.invalidateQueries({ queryKey: ['item', item.id] }),
    ])
  }
  catch (error) {
    toast.add({ title: errorMessage(error), color: 'error' })
  }
}
const activeDatabaseId = computed(() => route.path === '/databases' && !route.query.store ? String(route.query.database || '') || databases.value[0]?.id || '' : '')
const bookmarks = computed(() => (resourcesQ.data.value?.bookmarks ?? []).flatMap((bookmark) => {
  if (bookmark.targetType === 'database_view') {
    for (const database of resourcesQ.data.value?.databases ?? []) {
      if (database.archivedAt) continue
      const view = database.views.find(candidate => candidate.id === bookmark.targetId)
      if (view) return [{ ...bookmark, label: `${database.name} / ${view.name}`, icon: 'i-ph-layout', to: databasePath(database.id, false, view.id) }]
    }
  }
  if (bookmark.targetType === 'item') {
    const item = resourcesQ.data.value?.items.find(item=>item.id===bookmark.targetId)
    if (item) return [{ ...bookmark, label:item.title, icon:item.kind==='canvas'?'i-ph-selection-background':'i-ph-file-text', to:documentPath(item.id) }]
  }
  return []
}))
</script>

<template>
  <div class="space-y-3">
    <div class="px-2"><LayoutNavRow to="/data" :active="route.path === '/data'"><template #leading><UIcon name="i-ph-stack" class="size-[18px] text-muted" /></template>Overview</LayoutNavRow></div>
    <LayoutNavSection label="Pages" collapse-key="data:pages" :create-label="can(Permission.writeData) ? 'Create page' : undefined" @create="nav.createDocumentOpen.value = true">
      <LayoutSkeleton v-if="resourcesQ.isPending.value" variant="nav" :rows="2" />
      <LayoutLoadError v-else-if="resourcesQ.error.value" inline message="Pages did not load." :retry="resourcesQ.refetch" />
      <template v-else>
        <div
          v-if="draggingNestedItem?.kind === 'page'"
          class="mb-1 rounded-md border border-dashed px-2.5 py-1.5 text-xs transition-colors"
          :class="rootDropActive ? 'border-primary bg-primary/10 text-primary' : 'border-default text-muted'"
          @dragover.prevent="rootDropActive = true"
          @dragleave="rootDropActive = false"
          @drop="dropToRoot"
        >
          Drop here to move to top level
        </div>
        <p v-if="!hasRootPages" class="px-2 py-2 text-sm text-muted">No pages yet.</p>
        <DataItemTree v-else :items="items" root-kind="page" />
      </template>
    </LayoutNavSection>

    <LayoutNavSection
      label="Canvases"
      collapse-key="data:canvases"
      :create-label="can(Permission.manageDatabases) ? 'Create canvas' : undefined"
      @create="nav.createCanvasOpen.value = true"
    >
      <LayoutSkeleton v-if="resourcesQ.isPending.value" variant="nav" :rows="1" />
      <LayoutLoadError v-else-if="resourcesQ.error.value" inline message="Canvases did not load." :retry="resourcesQ.refetch" />
      <template v-else>
        <div
          v-if="draggingNestedItem?.kind === 'canvas'"
          class="mb-1 rounded-md border border-dashed px-2.5 py-1.5 text-xs transition-colors"
          :class="rootDropActive ? 'border-primary bg-primary/10 text-primary' : 'border-default text-muted'"
          @dragover.prevent="rootDropActive = true"
          @dragleave="rootDropActive = false"
          @drop="dropToRoot"
        >
          Drop here to move to top level
        </div>
        <p v-if="!hasRootCanvases" class="px-2 py-2 text-sm text-muted">No canvases yet.</p>
        <DataItemTree v-else :items="items" root-kind="canvas" />
      </template>
    </LayoutNavSection>

    <LayoutNavSection v-if="bookmarks.length" label="Bookmarks" collapse-key="data:bookmarks">
      <ul>
        <li v-for="bookmark in bookmarks" :key="`${bookmark.targetType}:${bookmark.targetId}`">
          <LayoutNavRow :to="bookmark.to" :title="bookmark.label" :active="route.fullPath === bookmark.to">
            <template #leading><UIcon :name="bookmark.icon" class="size-[18px] shrink-0 text-dimmed" /></template>
            {{ bookmark.label }}
          </LayoutNavRow>
        </li>
      </ul>
    </LayoutNavSection>

    <LayoutNavSection
      label="Databases"
      collapse-key="data:databases"
      :default-collapsed="route.path !== '/databases'"
      :create-label="!archived && can(Permission.manageDatabases) ? 'Create database' : undefined"
      @create="nav.createDatabaseOpen.value = true"
    >
      <LayoutSkeleton v-if="resourcesQ.isPending.value" variant="nav" :rows="2" />
      <LayoutLoadError v-else-if="resourcesQ.error.value" inline message="Data did not load." :retry="resourcesQ.refetch" />
      <p v-else-if="!databases.length && (archived || !resourcesQ.data.value?.stores?.length)" class="px-2 py-2 text-sm text-muted">{{ archived ? 'Nothing archived.' : 'No databases yet.' }}</p>
      <ul v-else>
        <li v-for="store in archived ? [] : resourcesQ.data.value?.stores" :key="store.id">
          <LayoutNavRow :to="'/databases?store=' + store.id" :active="route.query.store === store.id" :title="store.name">
            <template #leading><UIcon name="i-ph-database" class="size-[18px] shrink-0 text-dimmed" /></template>
            {{ store.name }}
          </LayoutNavRow>
        </li>
        <li v-for="database in databases" :key="database.id">
          <LayoutNavRow :to="databasePath(database.id, archived, database.views[0]?.id)" :title="database.name" :active="database.id === activeDatabaseId">
            <template #leading><UIcon name="i-ph-table" class="size-[18px] shrink-0 text-dimmed" /></template>
            {{ database.name }}
            <template #trailing><span v-if="database.itemCount" class="shrink-0 text-[11px] text-dimmed">{{ database.itemCount }}</span></template>
          </LayoutNavRow>
        </li>
      </ul>
      <LayoutNavRow v-if="!archived && resourcesQ.data.value?.stores && can(Permission.manageDatabases)" @click="nav.createStoreOpen.value = true">
        <template #leading><UIcon name="i-ph-plus" class="size-[18px] text-dimmed" /></template>
        Multi-table database
      </LayoutNavRow>
      <LayoutNavRow v-if="archived || hasArchivedDatabases" :to="databasePath(null, !archived)">
        <template #leading><UIcon :name="archived ? 'i-ph-table' : 'i-ph-archive'" class="size-[18px] shrink-0 text-dimmed" /></template>
        {{ archived ? 'Active databases' : 'Archived databases' }}
      </LayoutNavRow>
    </LayoutNavSection>

    <div v-if="can(Permission.manageDatabases)" class="px-2">
      <DataTrashButton>
        <template #trigger="{ open }">
          <LayoutNavRow aria-haspopup="dialog" @click="open">
            <template #leading><UIcon name="i-ph-trash" class="size-[18px] shrink-0 text-dimmed" /></template>
            Trash
          </LayoutNavRow>
        </template>
      </DataTrashButton>
    </div>
  </div>
</template>
