<script setup lang="ts">
import { useQueryClient } from '@tanstack/vue-query'
import type { DropdownMenuItem } from '@nuxt/ui'
import type { DataItemDetail, DataItemSummary } from '~~/shared/data-items'
import { itemPath } from '~~/shared/data-items'
import { Permission } from '~~/shared/permissions'

const props = withDefaults(defineProps<{
  items: DataItemSummary[]
  parentId?: string | null
  rootKind?: 'page' | 'canvas'
}>(), { parentId: null, rootKind: undefined })
const route = useRoute()
const { api } = useApi()
const { serverId } = useServer()
const { can } = useRoleGrants()
const qc = useQueryClient()
const toast = useToast()

const expanded = ref(new Set<string>())
const creatingFor = ref<string | null>(null)
const draggingId = useState<string | null>('data-tree-drag-id', () => null)
const dropTargetId = ref<string | null>(null)
const renamingId = ref<string | null>(null)
const renameDraft = ref('')
const renameBusy = ref(false)
const rowBusyId = ref<string | null>(null)

const children = computed(() =>
  props.items.filter(item =>
    item.parentId === props.parentId
    && (props.parentId !== null || (!item.databaseId && (!props.rootKind || item.kind === props.rootKind))),
  ),
)

const byId = computed(() => new Map(props.items.map(item => [item.id, item])))

function hasChildren(id: string) {
  return props.items.some(child => child.parentId === id)
}

function toggle(id: string) {
  const next = new Set(expanded.value)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  expanded.value = next
}

function isDescendant(candidateId: string, ancestorId: string): boolean {
  let cursor = byId.value.get(candidateId)
  while (cursor?.parentId) {
    if (cursor.parentId === ancestorId) return true
    cursor = byId.value.get(cursor.parentId)
  }
  return false
}

function canDropOn(targetId: string): boolean {
  const sourceId = draggingId.value
  if (!sourceId || sourceId === targetId) return false
  const source = byId.value.get(sourceId)
  if (!source || source.parentId === targetId) return false
  return !isDescendant(targetId, sourceId)
}

function onDragStart(item: DataItemSummary, event: DragEvent) {
  if (!can(Permission.manageDatabases)) return
  draggingId.value = item.id
  if (event.dataTransfer) {
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('text/plain', item.id)
  }
}

function onDragOver(targetId: string, event: DragEvent) {
  if (!canDropOn(targetId)) return
  event.preventDefault()
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
  dropTargetId.value = targetId
}

function onDragLeave(targetId: string) {
  if (dropTargetId.value === targetId) dropTargetId.value = null
}

function onDragEnd() {
  draggingId.value = null
  dropTargetId.value = null
}

async function onDrop(targetId: string, event: DragEvent) {
  event.preventDefault()
  const sourceId = draggingId.value
  dropTargetId.value = null
  draggingId.value = null
  if (!sourceId || sourceId === targetId) return
  const source = byId.value.get(sourceId)
  if (!source || source.parentId === targetId || isDescendant(targetId, sourceId)) return
  try {
    await api(`/api/items/${source.id}/move`, {
      method: 'POST',
      body: { version: source.version, parentId: targetId },
    })
    expanded.value = new Set(expanded.value).add(targetId)
    await Promise.all([
      qc.invalidateQueries({ queryKey: ['data-resources'] }),
      qc.invalidateQueries({ queryKey: ['item', source.id] }),
      qc.invalidateQueries({ queryKey: ['item', targetId] }),
    ])
  }
  catch (error) {
    toast.add({ title: errorMessage(error), color: 'error' })
  }
}

/** Auto-expand ancestor branches so the currently open nested page is always visible in the sidebar. */
function expandAncestorsForCurrentRoute() {
  const match = route.path.match(/^\/items\/([^/]+)/)
  if (!match) return
  const currentId = decodeURIComponent(match[1]!)
  let cursor = byId.value.get(currentId)
  let changed = false
  const next = new Set(expanded.value)
  while (cursor?.parentId) {
    if (!next.has(cursor.parentId)) {
      next.add(cursor.parentId)
      changed = true
    }
    cursor = byId.value.get(cursor.parentId)
  }
  if (changed) expanded.value = next
}

watch([() => route.path, () => props.items], expandAncestorsForCurrentRoute, { immediate: true })

async function createChildPage(parentId: string) {
  if (!serverId.value || creatingFor.value) return
  creatingFor.value = parentId
  try {
    const result = await api<{ item: DataItemDetail }>(`/api/servers/${serverId.value}/items`, {
      method: 'POST',
      body: { parentId },
    })
    expanded.value = new Set(expanded.value).add(parentId)
    qc.setQueryData(['item', result.item.id], result)
    await qc.invalidateQueries({ queryKey: ['data-resources'] })
    await navigateTo(itemPath(result.item.id))
  }
  catch (error) {
    toast.add({ title: errorMessage(error), color: 'error' })
  }
  finally {
    creatingFor.value = null
  }
}

function startRename(item: DataItemSummary) {
  renamingId.value = item.id
  renameDraft.value = item.title
}

function cancelRename() {
  renamingId.value = null
  renameDraft.value = ''
}

async function commitRename(item: DataItemSummary) {
  if (renamingId.value !== item.id || renameBusy.value) return
  const title = renameDraft.value.trim()
  if (!title || title === item.title) {
    cancelRename()
    return
  }
  renameBusy.value = true
  try {
    await api(`/api/items/${item.id}`, {
      method: 'PATCH',
      body: { title, version: item.version },
    })
    cancelRename()
    await Promise.all([
      qc.invalidateQueries({ queryKey: ['data-resources'] }),
      qc.invalidateQueries({ queryKey: ['item', item.id] }),
    ])
  }
  catch (error) {
    toast.add({ title: errorMessage(error), color: 'error' })
  }
  finally {
    renameBusy.value = false
  }
}

async function duplicateItem(item: DataItemSummary) {
  if (!serverId.value || rowBusyId.value) return
  rowBusyId.value = item.id
  try {
    const { item: full } = await api<{ item: DataItemDetail }>(`/api/items/${item.id}`)
    const cover = full.cover?.startsWith('gradient:') ? full.cover : null
    const created = await api<{ item: DataItemDetail }>(`/api/servers/${serverId.value}/items`, {
      method: 'POST',
      body: {
        kind: full.kind,
        title: `${full.title} (copy)`,
        content: full.content,
        icon: full.icon,
        cover,
        fullWidth: full.fullWidth,
        parentId: full.parentId,
      },
    })
    qc.setQueryData(['item', created.item.id], created)
    await qc.invalidateQueries({ queryKey: ['data-resources'] })
    await navigateTo(itemPath(created.item.id))
  }
  catch (error) {
    toast.add({ title: errorMessage(error), color: 'error' })
  }
  finally {
    rowBusyId.value = null
  }
}

async function copyItemLink(item: DataItemSummary) {
  try {
    const url = `${window.location.origin}${itemPath(item.id)}`
    await navigator.clipboard.writeText(url)
    toast.add({ title: 'Link copied' })
  }
  catch {
    toast.add({ title: 'Could not copy link', color: 'error' })
  }
}

async function trashItem(item: DataItemSummary) {
  if (rowBusyId.value) return
  rowBusyId.value = item.id
  try {
    await api(`/api/items/${item.id}`, { method: 'DELETE' })
    await qc.invalidateQueries({ queryKey: ['data-resources'] })
    qc.removeQueries({ queryKey: ['item', item.id] })
    toast.add({ title: `Moved "${item.title}" to Trash` })
    if (route.path === itemPath(item.id)) await navigateTo('/data')
  }
  catch (error) {
    toast.add({ title: errorMessage(error), color: 'error' })
  }
  finally {
    rowBusyId.value = null
  }
}

function rowMenuItems(item: DataItemSummary): DropdownMenuItem[][] {
  const actions: DropdownMenuItem[] = []
  if (can(Permission.writeData)) {
    actions.push({ label: 'Rename', icon: 'i-ph-pencil-simple', onSelect: () => startRename(item) })
    if (item.kind !== 'canvas' || can(Permission.manageDatabases)) {
      actions.push({ label: 'Duplicate', icon: 'i-ph-copy', onSelect: () => duplicateItem(item) })
    }
  }
  actions.push({ label: 'Copy link', icon: 'i-ph-link', onSelect: () => copyItemLink(item) })
  const groups: DropdownMenuItem[][] = [actions]
  if (can(Permission.manageDatabases)) {
    groups.push([{ label: 'Move to Trash', icon: 'i-ph-trash', color: 'error', onSelect: () => trashItem(item) }])
  }
  return groups
}
</script>

<template>
  <ul>
    <li v-for="item in children" :key="item.id">
      <div
        class="group/tree flex items-center rounded-md transition-colors"
        :class="dropTargetId === item.id ? 'bg-primary/10 ring-1 ring-primary' : ''"
        :draggable="can(Permission.manageDatabases) && renamingId !== item.id"
        @dragstart="onDragStart(item, $event)"
        @dragover="onDragOver(item.id, $event)"
        @dragleave="onDragLeave(item.id)"
        @drop="onDrop(item.id, $event)"
        @dragend="onDragEnd"
      >
        <div v-if="renamingId === item.id" class="flex min-w-0 flex-1 items-center gap-1 px-2 py-0.5">
          <UInput
            v-model="renameDraft"
            size="xs"
            autofocus
            class="min-w-0 flex-1"
            :disabled="renameBusy"
            @keydown.enter.prevent="commitRename(item)"
            @keydown.escape.prevent="cancelRename"
            @blur="commitRename(item)"
          />
        </div>
        <LayoutNavRow
          v-else
          :to="itemPath(item.id)"
          :title="item.title"
          :active="route.path === itemPath(item.id)"
          class="min-w-0 flex-1"
        >
          <template #leading>
            <button
              v-if="hasChildren(item.id)"
              type="button"
              :aria-label="`Expand ${item.title}`"
              :aria-expanded="expanded.has(item.id)"
              class="flex size-[18px] shrink-0 items-center justify-center rounded text-dimmed hover:bg-elevated hover:text-default"
              @click.prevent.stop="toggle(item.id)"
            >
              <UIcon
                :name="expanded.has(item.id) ? 'i-ph-caret-down' : 'i-ph-caret-right'"
                class="hidden size-3.5 group-hover/tree:block pointer-coarse:block"
              />
              <span v-if="item.icon" class="text-sm leading-none group-hover/tree:hidden pointer-coarse:hidden">{{ item.icon }}</span>
              <UIcon
                v-else
                :name="item.kind === 'canvas' ? 'i-ph-selection-background' : 'i-ph-file-text'"
                class="size-[18px] text-dimmed group-hover/tree:hidden pointer-coarse:hidden"
              />
            </button>
            <span v-else-if="item.icon" class="flex size-[18px] shrink-0 items-center justify-center text-sm leading-none">{{ item.icon }}</span>
            <UIcon
              v-else
              :name="item.kind === 'canvas' ? 'i-ph-selection-background' : 'i-ph-file-text'"
              class="size-[18px] shrink-0 text-dimmed"
            />
          </template>
          {{ item.title }}
          <template #trailing>
            <div class="flex items-center gap-0.5 opacity-0 transition-opacity group-hover/tree:opacity-100 focus-within:opacity-100">
              <UDropdownMenu :items="rowMenuItems(item)">
                <UButton
                  icon="i-ph-dots-three"
                  size="xs"
                  variant="ghost"
                  color="neutral"
                  :aria-label="`Actions for ${item.title}`"
                  :loading="rowBusyId === item.id"
                  @click.prevent.stop
                />
              </UDropdownMenu>
              <UButton
                v-if="can(Permission.writeData)"
                icon="i-ph-plus"
                size="xs"
                variant="ghost"
                color="neutral"
                :aria-label="`Add page inside ${item.title}`"
                :loading="creatingFor === item.id"
                @click.prevent.stop="createChildPage(item.id)"
              />
            </div>
          </template>
        </LayoutNavRow>
      </div>
      <DataItemTree
        v-if="expanded.has(item.id)"
        :items="items"
        :parent-id="item.id"
        class="ms-4 border-s border-default ps-1"
      />
    </li>
  </ul>
</template>
