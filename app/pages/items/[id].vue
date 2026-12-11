<script setup lang="ts">
import { errorMessage } from '#imports'
import type { DropdownMenuItem } from '@nuxt/ui'
import { useQuery, useQueryClient } from '@tanstack/vue-query'
import { Permission } from '~~/shared/permissions'
import { itemPath } from '~~/shared/data-items'
import type { DataItemDetail, DataItem, DataItemSummary } from '~~/shared/data-items'
import type { DatabaseValue } from '~~/shared/database'
import type { DocumentDTO, DatabaseItemDTO, DataResourcesDTO, MemberDTO } from '~~/shared/types'

definePageMeta({ layout: 'server', middleware: ['auth', 'manage-databases'], key: (route) => String(route.params.id) })

const { serverId } = useServer()
const { can } = useRoleGrants()
const isMobile = useIsMobile()
const { api } = useApi()
const route = useRoute()
const nav = useNavActions()
const qc = useQueryClient()
const toast = useToast()
const { setPeek } = useRightPanelContext()

const selectedId = computed(() => String(route.params.id))
const documentQ = useQuery({
  queryKey: computed(() => ['item', selectedId.value]),
  queryFn: () => api<{ item: DataItemDetail }>(`/api/items/${selectedId.value}`),
})
const activeDocument = computed(() =>
  documentQ.data.value?.item.id === selectedId.value ? documentQ.data.value.item : null,
)
const resourcesQ = useQuery({
  queryKey: computed(() => ['data-resources', serverId.value]),
  queryFn: () => api<DataResourcesDTO>(`/api/servers/${serverId.value}/data-resources`),
  enabled: computed(() => Boolean(serverId.value)),
})
const membersQ = useQuery({
  queryKey: computed(() => ['members', serverId.value]),
  queryFn: () => api<{ members: MemberDTO[] }>(`/api/servers/${serverId.value}/members`),
  enabled: computed(() => !!activeDocument.value?.databaseId),
})

/** Full ancestor chain for Notion-style breadcrumbs: Data / Parent / Child / Current. */
const crumbs = computed(() => {
  const base: Array<{ label: string; to?: string }> = [{ label: 'Data', to: '/data' }]
  const doc = activeDocument.value
  if (!doc) return [...base, { label: 'Pages' }]
  const items = resourcesQ.data.value?.items ?? []
  const byId = new Map<string, DataItemSummary>(items.map(item => [item.id, item]))
  const chain: DataItemSummary[] = []
  let parentId = doc.parentId
  const seen = new Set<string>([doc.id])
  while (parentId && !seen.has(parentId)) {
    seen.add(parentId)
    const ancestor = byId.get(parentId)
    if (!ancestor) break
    chain.unshift(ancestor)
    parentId = ancestor.parentId
  }
  for (const ancestor of chain) {
    base.push({ label: ancestor.title || 'Untitled', to: itemPath(ancestor.id) })
  }
  base.push({ label: title.value || doc.title || 'Untitled' })
  return base
})

const canvasDetailsOpen = ref(false)
const busy = ref(false)

async function invalidate() {
  await Promise.all(
    ['data-resources', 'items', 'database', 'data-references'].map((key) => qc.invalidateQueries({ queryKey: [key] })),
  )
}

async function patchProperty(fieldId: string, value: DatabaseValue) {
  if (busy.value || !(await save())) return
  busy.value = true
  try {
    const item = activeDocument.value!
    const result = await api<{ item: DatabaseItemDTO }>(`/api/items/${item.id}/properties`, {
      method: 'PATCH',
      body: { version: item.version, values: { [fieldId]: value } },
    })
    qc.setQueryData(['item', item.id], { item: { ...item, ...result.item } })
    rebase(result.item)
    await documentQ.refetch()
    await invalidate()
  }
  catch (error) {
    toast.add({ title: errorMessage(error), color: 'error' })
  }
  finally {
    busy.value = false
  }
}

async function createChild() {
  if (busy.value || !(await save())) return
  busy.value = true
  try {
    const result = await api<{ item: DataItemDetail }>(`/api/servers/${serverId.value}/items`, {
      method: 'POST',
      body: { parentId: selectedId.value },
    })
    await invalidate()
    await navigateTo(itemPath(result.item.id))
  }
  catch (error) {
    toast.add({ title: errorMessage(error), color: 'error' })
  }
  finally {
    busy.value = false
  }
}

function itemUpdated(item: DataItem | DocumentDTO) {
  qc.setQueryData(['item', item.id], { item: { ...activeDocument.value, ...item } })
  void invalidate()
}

function itemChanged(item: DataItem) {
  rebase(item)
  itemUpdated(item)
}

const { title, content, dirty, saving, saveError, save, discard, cancelScheduledSave, scheduleSave, rebase } = useDocumentDraft(
  activeDocument,
  async (id, patch) => {
    const result = await api<{ item: DataItem }>(`/api/items/${id}`, { method: 'PATCH', body: patch })
    return result.item
  },
  itemUpdated,
)

const deleting = ref(false)
useDocumentCreateGuard(save)
const showDelete = ref(false)
const showReload = ref(false)

/** Keep Global Right Panel aware of the active page or canvas for contextual agent help. */
watch([activeDocument, title], ([doc, currentTitle]) => {
  if (!doc) return
  setPeek({
    kind: 'data',
    title: currentTitle || doc.title || 'Untitled',
    subtitle: doc.kind === 'canvas' ? 'Canvas' : doc.databaseId ? 'Database record' : 'Page',
    path: itemPath(doc.id),
    actions: [
      { label: 'Summarize this page', icon: 'i-ph-sparkle', prompt: `Read item ${doc.id} ("${currentTitle || doc.title}") and give me a concise summary.` },
    ],
  })
}, { immediate: true })
onBeforeUnmount(() => setPeek(null))

async function reloadDocument() {
  const result = await documentQ.refetch()
  if (result.error) {
    toast.add({ title: errorMessage(result.error), color: 'error' })
    return
  }
  discard()
  showReload.value = false
}

onBeforeRouteUpdate(() => save())
onBeforeRouteLeave(() => save())

function beforeUnload(event: BeforeUnloadEvent) {
  if (!dirty.value && !saving.value) return
  event.preventDefault()
  event.returnValue = ''
}

onMounted(() => window.addEventListener('beforeunload', beforeUnload))
onBeforeUnmount(() => window.removeEventListener('beforeunload', beforeUnload))

async function removeDocument() {
  const document = activeDocument.value
  if (!document || deleting.value || saving.value) return
  cancelScheduledSave()
  deleting.value = true
  try {
    await api(`/api/items/${document.id}`, { method: 'DELETE' })
    discard()
    showDelete.value = false
    qc.removeQueries({ queryKey: ['item', document.id] })
    await qc.invalidateQueries({ queryKey: ['data-resources'] })
    await navigateTo('/data', { replace: true })
    toast.add({ title: 'Moved to Trash', color: 'success' })
  }
  catch (error) {
    toast.add({ title: errorMessage(error), color: 'error' })
  }
  finally {
    deleting.value = false
  }
}

const isCanvas = computed(() => activeDocument.value?.kind === 'canvas')

function parseDocument(html: string) {
  return new DOMParser().parseFromString(html, 'text/html').body
}

const canvasDetailsBadge = computed(() => {
  const doc = activeDocument.value
  if (!doc) return 0
  const notes = parseDocument(doc.content)
  return doc.children.length + (notes.textContent?.trim() || notes.querySelector('img, section[data-zugoid-embed]') ? 1 : 0)
})

const pageHeadings = computed(() => {
  if (isCanvas.value || !content.value) return []
  const items: Array<{ level: 1 | 2 | 3; text: string; index: number }> = []
  parseDocument(content.value).querySelectorAll('h1, h2, h3').forEach((heading, index) => {
    const text = heading.textContent?.trim()
    if (text) items.push({ level: Number(heading.tagName[1]) as 1 | 2 | 3, text, index })
  })
  return items
})

function scrollToHeading(index: number) {
  const headings = document.querySelectorAll('.data-page-content .tiptap h1, .data-page-content .tiptap h2, .data-page-content .tiptap h3')
  headings[index]?.scrollIntoView({ behavior: 'smooth', block: 'start' })
}

async function duplicateCurrentPage() {
  const doc = activeDocument.value
  if (!doc || !serverId.value || busy.value) return
  if (!(await save())) return
  busy.value = true
  try {
    const cover = doc.cover?.startsWith('gradient:') ? doc.cover : null
    const created = await api<{ item: DataItemDetail }>(`/api/servers/${serverId.value}/items`, {
      method: 'POST',
      body: {
        kind: doc.kind,
        title: `${title.value || doc.title} (copy)`,
        content: content.value,
        icon: doc.icon,
        cover,
        fullWidth: doc.fullWidth,
        parentId: doc.parentId,
      },
    })
    qc.setQueryData(['item', created.item.id], created)
    await invalidate()
    await navigateTo(itemPath(created.item.id))
  }
  catch (error) {
    toast.add({ title: errorMessage(error), color: 'error' })
  }
  finally {
    busy.value = false
  }
}

async function copyPageLink() {
  const doc = activeDocument.value
  if (!doc) return
  try {
    await navigator.clipboard.writeText(`${window.location.origin}${itemPath(doc.id)}`)
    toast.add({ title: 'Link copied' })
  }
  catch {
    toast.add({ title: 'Could not copy link', color: 'error' })
  }
}

async function togglePageFullWidth() {
  const doc = activeDocument.value
  if (!doc || busy.value || !can(Permission.writeData)) return
  busy.value = true
  try {
    if (!(await save())) return
    await nextTick()
    const latest = activeDocument.value
    if (!latest) return
    const result = await api<{ item: DataItemDetail }>(`/api/items/${latest.id}`, {
      method: 'PATCH',
      body: { version: latest.version, fullWidth: !latest.fullWidth },
    })
    itemChanged(result.item)
  }
  catch (error) {
    toast.add({ title: 'Could not update page width', description: errorMessage(error), color: 'error' })
  }
  finally {
    busy.value = false
  }
}

const markdownRef = ref<{ openModal: () => void; download: () => Promise<void> } | null>(null)

const pageActionsMenu = computed<DropdownMenuItem[][]>(() => {
  const doc = activeDocument.value
  if (!doc) return []
  const groups: DropdownMenuItem[][] = []
  if (!isCanvas.value && can(Permission.writeData)) {
    groups.push([
      {
        label: 'Full width',
        icon: 'i-ph-arrows-out-line-horizontal',
        type: 'checkbox',
        checked: Boolean(doc.fullWidth),
        onUpdateChecked: () => void togglePageFullWidth(),
      },
    ])
  }
  const primary: DropdownMenuItem[] = [
    { label: 'Copy link', icon: 'i-ph-link', onSelect: () => void copyPageLink() },
  ]
  if (can(Permission.writeData) && (doc.kind !== 'canvas' || can(Permission.manageDatabases))) {
    primary.unshift({ label: 'Duplicate', icon: 'i-ph-copy', onSelect: () => void duplicateCurrentPage() })
  }
  groups.push(primary)
  if (!isCanvas.value) {
    const mdActions: DropdownMenuItem[] = [
      { label: 'Export Markdown', icon: 'i-ph-download-simple', onSelect: () => void markdownRef.value?.download() },
    ]
    if (can(Permission.writeData)) {
      mdActions.push({ label: 'Import Markdown…', icon: 'i-ph-file-md', onSelect: () => markdownRef.value?.openModal() })
    }
    groups.push(mdActions)
  }
  if (can(Permission.manageDatabases)) {
    groups.push([{ label: 'Move to Trash', icon: 'i-ph-trash', color: 'error', onSelect: () => { showDelete.value = true } }])
  }
  return groups
})
</script>

<template>
  <div class="flex h-full min-h-0 min-w-0 flex-col">
    <LayoutPageHeader
      icon="i-ph-stack"
      :crumbs="crumbs"
    >
      <template #actions>
        <UButton
          v-if="isCanvas && activeDocument"
          color="neutral"
          variant="soft"
          size="sm"
          icon="i-ph-sidebar-simple"
          :label="isMobile ? undefined : canvasDetailsBadge ? `Notes & Details (${canvasDetailsBadge})` : 'Notes & Details'"
          @click="canvasDetailsOpen = true"
        />
        <DataMarkdownTransfer
          v-if="!isCanvas"
          ref="markdownRef"
          :document-id="activeDocument?.id"
          :save-draft="save"
          :writable="can(Permission.writeData)"
          hide-trigger
        />
        <span v-if="activeDocument" class="text-xs text-dimmed">{{
          saving ? 'Saving…' : saveError ? 'Not saved' : dirty ? 'Unsaved' : 'Saved'
        }}</span>
        <DataBookmarkButton
          v-if="activeDocument"
          :server-id="serverId"
          target-type="item"
          :target-id="activeDocument.id"
        />
        <DataDocumentHistory
          v-if="activeDocument && !isCanvas"
          :document-id="activeDocument.id"
          :version="activeDocument.version"
          :writable="can(Permission.writeData)"
          :save-draft="save"
          @restored="itemUpdated"
        />
        <UDropdownMenu v-if="activeDocument && pageActionsMenu.length" :items="pageActionsMenu">
          <UButton
            color="neutral"
            variant="ghost"
            icon="i-ph-dots-three"
            aria-label="Page actions"
            :disabled="saving || deleting || busy"
          />
        </UDropdownMenu>
        <UButton
          v-if="can(Permission.writeData) && !isCanvas"
          icon="i-ph-plus"
          :label="isMobile ? undefined : 'Page'"
          aria-label="New page"
          :loading="nav.documentCreating.value"
          @click="nav.createDocumentOpen.value = true"
        />
      </template>
    </LayoutPageHeader>

    <div v-if="documentQ.isPending.value"><LayoutSkeleton variant="document" /></div>
    <LayoutLoadError v-else-if="documentQ.error.value" message="Page did not load." :retry="() => documentQ.refetch()" />
    <LayoutEmptyState
      v-else-if="!activeDocument"
      icon="i-ph-file-text"
      title="Page not found"
      description="Notes, specs and guides your team edits together, with a bookmark for the ones you keep coming back to."
    >
      <UButton
        v-if="can(Permission.writeData)"
        icon="i-ph-plus"
        label="Create page"
        :loading="nav.documentCreating.value"
        @click="nav.createDocumentOpen.value = true"
      />
    </LayoutEmptyState>

    <!-- FULL-BLEED CANVAS MODE -->
    <main v-else-if="isCanvas" class="flex min-h-0 flex-1 flex-col overflow-hidden">
      <DataCanvasEditor :item-id="activeDocument.id" class="min-h-0 flex-1" />

      <USlideover v-model:open="canvasDetailsOpen" title="Canvas notes & details" :ui="{ content: 'max-w-xl' }">
        <template #body>
          <div class="space-y-6">
            <DataItemLocation :item="activeDocument" :save-draft="save" :disabled="busy" @updated="itemChanged" />
            <DataItemAppearance
              :item="activeDocument"
              :save-draft="save"
              :writable="can(Permission.writeData)"
              :show-width-toggle="false"
              @updated="itemChanged"
            />
            <UInput
              v-model="title"
              placeholder="Untitled canvas"
              :readonly="!can(Permission.writeData)"
              variant="none"
              size="xl"
              aria-label="Canvas title"
              class="w-full"
              :ui="{ base: 'px-0 text-2xl font-semibold' }"
              @update:model-value="scheduleSave"
            />
            <dl v-if="activeDocument.databaseId" class="divide-y divide-default">
              <div
                v-for="field in activeDocument.fields"
                :key="field.id"
                class="grid grid-cols-[minmax(7rem,1fr)_3fr] items-center gap-4 py-2"
              >
                <dt class="text-sm text-muted">{{ field.name }}</dt>
                <dd>
                  <DataFieldEditor
                    :field="field"
                    :value="activeDocument.values[field.id]"
                    :item-id="activeDocument.id"
                    :attachments="Object.fromEntries(activeDocument.attachments.map(a => [a.id, a]))"
                    :members="membersQ.data.value?.members ?? []"
                    :linked="activeDocument.linked"
                    :disabled="busy || saving || !can(Permission.writeData)"
                    @update="patchProperty(field.id, $event)"
                  />
                </dd>
              </div>
            </dl>
            <div>
              <h3 class="mb-2 text-xs font-medium uppercase tracking-wide text-muted">Notes</h3>
              <DataPageEditor
                v-model="content"
                :item-id="activeDocument.id"
                :editable="can(Permission.writeData)"
                compact
                @change="scheduleSave"
              />
            </div>
            <section class="space-y-2" aria-label="Child pages">
              <div class="flex items-center justify-between">
                <h3 class="text-xs font-medium uppercase tracking-wide text-muted">Pages inside</h3>
                <UButton v-if="can(Permission.writeData)" label="Add page" icon="i-ph-plus" variant="ghost" size="xs" :disabled="busy || saving" @click="createChild" />
              </div>
              <ULink v-for="child in activeDocument.children" :key="child.id" :to="itemPath(child.id)" class="block rounded border border-default p-2.5 text-sm hover:bg-elevated">
                {{ child.icon || '↳' }} {{ child.title }}
              </ULink>
            </section>
            <DataReferences :id="activeDocument.id" type="item" :writable="can(Permission.writeData)" />
          </div>
        </template>
      </USlideover>
    </main>

    <!-- CORE NOTION WIKI PAGE MODE -->
    <main v-else class="relative min-h-0 flex-1 overflow-y-auto">
      <nav
        v-if="pageHeadings.length >= 2"
        aria-label="Table of contents"
        class="group/toc fixed end-5 top-1/2 z-20 hidden -translate-y-1/2 flex-col items-end xl:flex"
      >
        <div class="flex flex-col items-end gap-2 rounded-lg p-2">
          <span
            v-for="heading in pageHeadings"
            :key="heading.index"
            class="block h-0.5 rounded-full bg-inverted/35 transition-colors group-hover/toc:bg-primary/70"
            :class="heading.level === 1 ? 'w-5' : heading.level === 2 ? 'w-3.5' : 'w-2'"
          />
        </div>
        <div class="pointer-events-none absolute end-0 top-0 w-56 rounded-xl border border-default bg-default/95 p-2.5 opacity-0 shadow-lg backdrop-blur transition-opacity group-hover/toc:pointer-events-auto group-hover/toc:opacity-100">
          <p class="mb-1.5 px-1.5 text-[11px] font-medium uppercase tracking-wide text-dimmed">On this page</p>
          <ul class="max-h-72 space-y-0.5 overflow-y-auto">
            <li v-for="heading in pageHeadings" :key="heading.index">
              <button
                type="button"
                class="block w-full truncate rounded px-1.5 py-1 text-start text-xs text-muted transition-colors hover:bg-elevated hover:text-highlighted"
                :class="heading.level === 2 ? 'ps-3.5' : heading.level === 3 ? 'ps-6' : 'font-medium'"
                @click="scrollToHeading(heading.index)"
              >
                {{ heading.text }}
              </button>
            </li>
          </ul>
        </div>
      </nav>
      <UAlert
        v-if="saveError"
        color="error"
        title="Page not saved"
        :description="errorMessage(saveError)"
        class="m-4 w-auto"
      >
        <template #actions>
          <UButton label="Retry save" color="error" variant="soft" :loading="saving" @click="save()" />
          <UButton label="Reload latest" color="neutral" variant="outline" :disabled="saving" @click="showReload = true" />
        </template>
      </UAlert>

      <div
        class="data-page-content mx-auto w-full px-5 py-8 sm:px-10"
        :class="activeDocument.fullWidth ? 'max-w-none' : 'max-w-4xl'"
      >
        <DataItemLocation :item="activeDocument" :save-draft="save" :disabled="busy" @updated="itemChanged" />
        <DataItemAppearance
          :item="activeDocument"
          :save-draft="save"
          :writable="can(Permission.writeData)"
          :show-width-toggle="false"
          @updated="itemChanged"
        />
        <UInput
          v-model="title"
          placeholder="Untitled"
          :disabled="nav.documentCreating.value"
          :readonly="!can(Permission.writeData)"
          variant="none"
          size="xl"
          aria-label="Page title"
          class="mb-5 w-full"
          :ui="{ base: 'px-0 text-3xl font-semibold sm:text-4xl' }"
          @update:model-value="scheduleSave"
        />

        <dl v-if="activeDocument.databaseId" class="mb-8 divide-y divide-default rounded-lg border border-default/70 px-4 py-1">
          <div
            v-for="field in activeDocument.fields"
            :key="field.id"
            class="grid grid-cols-[minmax(7rem,1fr)_3fr] items-center gap-4 py-2"
          >
            <dt class="text-sm text-muted">{{ field.name }}</dt>
            <dd>
              <DataFieldEditor
                :field="field"
                :value="activeDocument.values[field.id]"
                :item-id="activeDocument.id"
                :attachments="Object.fromEntries(activeDocument.attachments.map(a => [a.id, a]))"
                :members="membersQ.data.value?.members ?? []"
                :linked="activeDocument.linked"
                :disabled="busy || saving || !can(Permission.writeData)"
                @update="patchProperty(field.id, $event)"
              />
            </dd>
          </div>
        </dl>

        <DataPageEditor
          v-model="content"
          :item-id="activeDocument.id"
          :editable="can(Permission.writeData)"
          @change="scheduleSave"
        />

        <section v-if="activeDocument.children.length || can(Permission.writeData)" class="my-8 space-y-2" aria-label="Child pages">
          <div class="flex items-center justify-between">
            <h2 class="text-sm font-medium text-muted">Pages inside</h2>
            <UButton
              v-if="can(Permission.writeData)"
              label="Add page"
              icon="i-ph-plus"
              variant="ghost"
              size="xs"
              :disabled="busy || saving"
              @click="createChild"
            />
          </div>
          <ULink
            v-for="child in activeDocument.children"
            :key="child.id"
            :to="itemPath(child.id)"
            class="flex items-center gap-2 rounded-lg border border-default p-3 text-sm hover:bg-elevated"
          >
            <span>{{ child.icon || '↳' }}</span>
            <span class="truncate font-medium text-highlighted">{{ child.title }}</span>
          </ULink>
        </section>

        <DataReferences
          v-if="activeDocument"
          :id="activeDocument.id"
          type="item"
          :writable="can(Permission.writeData)"
        />
      </div>
    </main>

    <UModal v-model:open="showReload" title="Discard unsaved changes?">
      <template #body>
        <p class="text-sm text-muted">
          This replaces your draft with the latest saved page. Copy any text you want to keep first.
        </p>
      </template>
      <template #footer>
        <UButton color="neutral" variant="ghost" label="Cancel" @click="showReload = false" />
        <UButton color="error" label="Discard and reload" :loading="documentQ.isFetching.value" @click="reloadDocument" />
      </template>
    </UModal>
    <UModal v-model:open="showDelete" title="Move page to Trash?">
      <template #body><p class="text-sm text-muted">You can restore this from Trash in Data.</p></template>
      <template #footer>
        <UButton color="neutral" variant="ghost" label="Cancel" @click="showDelete = false" />
        <UButton color="error" label="Move to Trash" :loading="deleting" @click="removeDocument" />
      </template>
    </UModal>
  </div>
</template>

<style scoped>
.data-page-content:has([data-page-embed]) {
  max-width: none;
  padding-inline: clamp(1rem, 2vw, 1.5rem);
}

.data-page-content:has([data-page-embed]) :deep(.tiptap) {
  padding-inline: 0;
}

.data-page-content:has([data-page-embed]) :deep(.tiptap > :not([data-page-embed])) {
  max-width: 72ch;
}
</style>
