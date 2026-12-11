<script setup lang="ts">
/**
 * True Notion-style Side-Peek for a database record:
 * Cover & icon, title, all typed properties, AND the full rich page editor + child pages,
 * all editable right inside the slideover without losing your place in the table/board/gallery.
 */
import { useQuery, useQueryClient } from '@tanstack/vue-query'
import { itemPath, type DataItem, type DataItemDetail, type ItemAttachmentDTO } from '~~/shared/data-items'
import type { DatabaseOptionColor, DatabaseValue } from '~~/shared/database'
import { formatMessageTime } from '~~/shared/format'
import type { DatabaseFieldDTO, DatabaseItemDTO, DocumentDTO, LinkedRecordDTO, MemberDTO } from '~~/shared/types'
import { useSwipeToClose } from '~/composables/useSwipeToClose'
import { fieldIcon } from '~/utils/database-fields'

const props = withDefaults(defineProps<{
  item: DatabaseItemDTO | null
  fields: DatabaseFieldDTO[]
  databaseName: string
  members?: MemberDTO[]
  linked?: Record<string, LinkedRecordDTO>
  attachments?: Record<string, ItemAttachmentDTO>
  canWrite?: boolean
  canManageFields?: boolean
  canDelete?: boolean
  saving?: boolean
  loading?: boolean
}>(), { members: () => [], linked: () => ({}), attachments: () => ({}), canWrite: false, canManageFields: false, canDelete: false, saving: false, loading: false })

const open = defineModel<boolean>('open', { default: false })
const emit = defineEmits<{
  update: [patch: { title?: string; values?: Record<string, DatabaseValue> }]
  linked: [records: LinkedRecordDTO[]]
  attached: [attachment: ItemAttachmentDTO]
  createOption: [payload: { field: DatabaseFieldDTO; option: string }]
  updateOptionColor: [payload: { field: DatabaseFieldDTO; option: string; color: DatabaseOptionColor }]
  delete: []
}>()

const { api } = useApi()
const { serverId } = useServer()
const qc = useQueryClient()
const toast = useToast()

const itemId = computed(() => props.item?.id ?? null)
const detailQ = useQuery({
  queryKey: computed(() => ['item', itemId.value]),
  queryFn: () => api<{ item: DataItemDetail }>(`/api/items/${itemId.value}`),
  enabled: computed(() => open.value && Boolean(itemId.value)),
})

const activeDetail = computed(() =>
  detailQ.data.value?.item.id === itemId.value ? detailQ.data.value.item : null,
)

const mergedAttachments = computed<Record<string, ItemAttachmentDTO>>(() => ({
  ...props.attachments,
  ...Object.fromEntries((activeDetail.value?.attachments ?? []).map(a => [a.id, a])),
}))

function onItemUpdated(updated: DataItem | DocumentDTO) {
  if (activeDetail.value) {
    qc.setQueryData(['item', updated.id], { item: { ...activeDetail.value, ...updated } })
  }
  void qc.invalidateQueries({ queryKey: ['database'] })
  void qc.invalidateQueries({ queryKey: ['data-resources'] })
}

const { content, saving: contentSaving, save: saveContent, scheduleSave, rebase } = useDocumentDraft(
  activeDetail,
  async (id, patch) => {
    const result = await api<{ item: DataItem }>(`/api/items/${id}`, { method: 'PATCH', body: { content: patch.content, version: patch.version } })
    return result.item
  },
  onItemUpdated,
)

// Keep draft version synced when properties change from the parent table
watch(() => props.item?.version, (version) => {
  if (version && props.item) rebase({ id: props.item.id, version })
})

watch(open, (isOpen) => {
  if (!isOpen) void saveContent()
})

const creatingChild = ref(false)
async function createChild() {
  if (!activeDetail.value || !serverId.value || creatingChild.value) return
  if (!(await saveContent())) return
  creatingChild.value = true
  try {
    const result = await api<{ item: DataItemDetail }>(`/api/servers/${serverId.value}/items`, {
      method: 'POST',
      body: { parentId: activeDetail.value.id },
    })
    await Promise.all([detailQ.refetch(), qc.invalidateQueries({ queryKey: ['data-resources'] })])
    await navigateTo(itemPath(result.item.id))
  }
  catch (error) {
    toast.add({ title: errorMessage(error), color: 'error' })
  }
  finally {
    creatingChild.value = false
  }
}

function onAppearanceChanged(updated: DataItem) {
  rebase(updated)
  onItemUpdated(updated)
}

const creator = computed(() => props.members.find(member => member.user.id === props.item?.createdBy)?.user.displayName)
function updateTitle(event: Event) {
  const title = (event.target as HTMLInputElement).value.trim()
  if (title && title !== props.item?.title) emit('update', { title })
}
const swipe = useSwipeToClose(() => { open.value = false })
</script>

<template>
  <USlideover v-model:open="open" :title="item?.title || 'Record'" :description="databaseName" :ui="{ content: 'max-w-2xl', header: 'sr-only', body: 'p-0' }">
    <template #body>
      <div class="contents" v-on="swipe">
        <div v-if="loading" class="p-6"><LayoutSkeleton variant="form" /></div>
        <LayoutEmptyState v-else-if="!item" icon="i-ph-table" title="Record not found" description="It may have been deleted, or it is outside your access." />
        <div v-else class="flex h-full min-h-0 flex-col">
          <div class="flex items-center gap-1 border-b border-default/60 px-4 py-2.5 text-xs text-muted">
            <UIcon name="i-ph-table" class="size-4" />
            <span class="truncate font-medium">{{ databaseName }}</span>
            <span v-if="saving || contentSaving" class="ms-2 flex items-center gap-1">
              <span class="size-1.5 animate-pulse rounded-full bg-primary" />Saving
            </span>
            <UButton :to="itemPath(item.id)" icon="i-ph-arrows-out-simple" label="Open full page" color="neutral" variant="ghost" size="xs" class="ms-auto" />
            <UButton icon="i-ph-x" color="neutral" variant="ghost" size="xs" aria-label="Close record" @click="open = false" />
          </div>

          <div class="min-h-0 flex-1 overflow-y-auto px-6 pb-10 pt-5">
            <DataItemAppearance
              v-if="activeDetail"
              :item="activeDetail"
              :save-draft="saveContent"
              :writable="canWrite"
              :show-width-toggle="false"
              @updated="onAppearanceChanged"
            />

            <UInput
              :model-value="item.title"
              variant="none"
              size="xl"
              aria-label="Record title"
              placeholder="Untitled"
              :disabled="!canWrite"
              class="mt-1 w-full"
              :ui="{ base: 'px-0 text-2xl font-semibold text-highlighted' }"
              @change="updateTitle"
            />

            <dl class="mt-4 divide-y divide-default border-y border-default/70">
              <div v-for="field in fields" :key="field.id" class="group grid grid-cols-[9rem_1fr] items-start gap-3 py-1">
                <dt class="flex h-9 min-w-0 items-center gap-1.5 text-sm text-muted">
                  <UIcon :name="fieldIcon(field.type)" class="size-4 shrink-0 text-dimmed" />
                  <span class="truncate">{{ field.name }}</span>
                </dt>
                <dd class="min-w-0">
                  <DataFieldEditor
                    :field="field"
                    :value="item.values[field.id]"
                    :item-id="item.id"
                    :members="members"
                    :linked="linked"
                    :attachments="mergedAttachments"
                    :disabled="!canWrite"
                    :can-manage-fields="canManageFields"
                    cell
                    @update="emit('update', { values: { [field.id]: $event } })"
                    @linked="emit('linked', $event)"
                    @attached="emit('attached', $event)"
                    @create-option="emit('createOption', $event)"
                    @update-option-color="emit('updateOptionColor', $event)"
                  />
                </dd>
              </div>
              <p v-if="!fields.length" class="py-3 text-sm text-muted">This database has no fields yet. Add one with + in the table header.</p>
            </dl>

            <!-- Live Page Body right inside Side-Peek (Core Notion experience) -->
            <div class="mt-6">
              <LayoutSkeleton v-if="detailQ.isPending.value && !activeDetail" variant="document" />
              <DataPageEditor
                v-else-if="activeDetail"
                v-model="content"
                :item-id="activeDetail.id"
                :editable="canWrite"
                compact
                @change="scheduleSave"
              />
            </div>

            <section v-if="activeDetail && (activeDetail.children.length || canWrite)" class="mt-6 space-y-2" aria-label="Child pages">
              <div class="flex items-center justify-between">
                <h3 class="text-xs font-medium text-muted">Pages inside</h3>
                <UButton v-if="canWrite" label="Add page" icon="i-ph-plus" variant="ghost" size="xs" :loading="creatingChild" @click="createChild" />
              </div>
              <ULink
                v-for="child in activeDetail.children"
                :key="child.id"
                :to="itemPath(child.id)"
                class="flex items-center gap-2 rounded-md border border-default px-3 py-2 text-sm hover:bg-elevated"
              >
                <span>{{ child.icon || '↳' }}</span>
                <span class="truncate font-medium text-highlighted">{{ child.title }}</span>
              </ULink>
            </section>

            <DataReferences :id="item.id" type="item" :writable="canWrite" />

            <div class="mt-6 flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-default pt-4 text-xs text-dimmed">
              <span>Created {{ formatMessageTime(item.createdAt).replace(/^(Today|Yesterday)/, word => word.toLowerCase()) }}<template v-if="creator"> by {{ creator }}</template></span>
              <span v-if="item.updatedAt !== item.createdAt">Edited {{ formatMessageTime(item.updatedAt).replace(/^(Today|Yesterday)/, word => word.toLowerCase()) }}</span>
              <UButton v-if="canDelete" label="Move to Trash" icon="i-ph-trash" color="error" variant="ghost" size="xs" class="ms-auto" @click="emit('delete')" />
            </div>
          </div>
        </div>
      </div>
    </template>
  </USlideover>
</template>
