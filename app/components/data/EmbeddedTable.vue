<script setup lang="ts">
import { errorMessage } from '#imports'
import { useQuery, useQueryClient } from '@tanstack/vue-query'
import { refDebounced } from '@vueuse/core'
import { Permission } from '~~/shared/permissions'
import { itemPath, type ItemAttachmentDTO } from '~~/shared/data-items'
import type { DatabaseItemDTO, DatabasePageDTO, MemberDTO } from '~~/shared/types'
import { cardCoverFor, optionBadgeClass, viewIcon } from '~/utils/database-fields'

const props = defineProps<{ databaseId: string; viewId: string }>()
const { api, serverUrl } = useApi()
const { serverId } = useServer()
const { can } = useRoleGrants()
const qc = useQueryClient()
const toast = useToast()

const page = ref(1)
const pageSize = 20
const search = ref('')
const debouncedSearch = refDebounced(search, 250)
const adding = ref(false)
const attachmentCache = ref<Record<string, ItemAttachmentDTO>>({})

const key = computed(() => ['embedded-table', serverId.value, props.databaseId, props.viewId, page.value, debouncedSearch.value])
const table = useQuery({
  queryKey: key,
  queryFn: () => api<DatabasePageDTO>(`/api/databases/${encodeURIComponent(props.databaseId)}`, {
    query: { view: props.viewId, page: page.value, pageSize, search: debouncedSearch.value || undefined },
  }),
})
const data = computed(() => table.data.value)
const fields = computed(() => {
  if (!data.value) return []
  const { database, view } = data.value
  const visible = view.config.visibleFieldIds
  return visible === null ? database.fields : visible.flatMap(id => database.fields.filter(field => field.id === id))
})
const attachments = computed<Record<string, ItemAttachmentDTO>>(() => ({
  ...data.value?.attachments,
  ...attachmentCache.value,
}))
function rememberAttachment(att: ItemAttachmentDTO) {
  attachmentCache.value = { ...attachmentCache.value, [att.id]: att }
}

const people = useQuery({
  queryKey: computed(() => ['members', serverId.value]),
  queryFn: () => api<{ members: MemberDTO[] }>(`/api/servers/${serverId.value}/members`),
  enabled: computed(() => Boolean(serverId.value) && fields.value.some(field => field.type === 'person')),
})
const members = computed(() => people.data.value?.members ?? [])
const membersById = computed(() => Object.fromEntries(members.value.map(member => [member.user.id, member.user])))
const writable = computed(() => Boolean(data.value && !data.value.database.archivedAt && can(Permission.writeData)))

const edits = useDatabaseEdits(
  async (id, patch) => (await api<{ item: DatabaseItemDTO }>(`/api/items/${id}/properties`, { method: 'PATCH', body: patch })).item,
  () => {
    void qc.invalidateQueries({ queryKey: ['embedded-table', serverId.value, props.databaseId] })
    void qc.invalidateQueries({ queryKey: ['database', props.databaseId] })
  },
)
const rows = computed(() => (data.value?.items ?? []).map(edits.display))
const failed = computed(() => [...edits.edits.values()].filter(edit => edit.error))

watch(() => data.value?.total, (total) => {
  if (total !== undefined) page.value = Math.min(page.value, Math.max(1, Math.ceil(total / pageSize)))
})

async function retry(item: DatabaseItemDTO) {
  try {
    const { item: latest } = await api<{ item: DatabaseItemDTO }>(`/api/items/${item.id}`)
    await edits.retry(latest)
  }
  catch (error) {
    const edit = edits.edits.get(item.id)
    if (edit) edit.error = error
  }
}

async function quickAdd(values: Record<string, unknown> = {}) {
  if (!writable.value || adding.value) return
  adding.value = true
  try {
    await api(`/api/databases/${encodeURIComponent(props.databaseId)}/items`, {
      method: 'POST',
      body: { title: 'Untitled', values },
    })
    await Promise.all([
      qc.invalidateQueries({ queryKey: ['embedded-table', serverId.value, props.databaseId] }),
      qc.invalidateQueries({ queryKey: ['database', props.databaseId] }),
    ])
  }
  catch (error) {
    toast.add({ title: errorMessage(error), color: 'error' })
  }
  finally {
    adding.value = false
  }
}

const boardField = computed(() => data.value?.database.fields.find(field => field.id === data.value?.view.config.groupFieldId) ?? null)
const boardGroups = computed(() => {
  const field = boardField.value
  if (!field) return []
  return [
    ...field.options.map(option => ({ key: option, label: option, items: rows.value.filter(item => item.values[field.id] === option) })),
    { key: '', label: 'No value', items: rows.value.filter(item => !item.values[field.id]) },
  ]
})
</script>

<template>
  <div v-if="table.isPending.value" class="p-3"><LayoutSkeleton variant="table" /></div>
  <LayoutLoadError v-else-if="table.error.value" class="p-3" inline message="Could not load this database view." :retry="table.refetch" />
  <div v-else-if="data?.view.id === viewId">
    <div class="flex flex-wrap items-center gap-2 border-b border-default px-3 py-2">
      <UIcon :name="viewIcon(data.view.layout)" class="size-4 text-muted" />
      <h3 class="text-sm font-medium text-highlighted">{{ data.database.name }} <span class="text-muted">/ {{ data.view.name }}</span></h3>
      <div class="ms-auto flex items-center gap-1.5">
        <UInput v-model="search" size="xs" icon="i-ph-magnifying-glass" placeholder="Filter…" class="w-32 sm:w-44" />
        <UButton v-if="writable" size="xs" color="neutral" variant="soft" icon="i-ph-plus" label="New" :loading="adding" @click="quickAdd()" />
      </div>
    </div>

    <UAlert v-for="edit in failed" :key="edit.item.id" class="m-2" color="error" :title="`${edit.item.title}: changes not saved`" :description="errorMessage(edit.error)">
      <template #actions>
        <UButton label="Retry" size="xs" @click="retry(edit.item)" />
        <UButton label="Discard" size="xs" color="neutral" variant="ghost" @click="edits.discard(edit.item)" />
      </template>
    </UAlert>

    <p v-if="!rows.length && data.view.layout !== 'board'" class="px-3 py-5 text-center text-sm text-muted">No records in this view.</p>

    <!-- TABLE LAYOUT -->
    <div v-else-if="data.view.layout === 'table'" class="overflow-x-auto">
      <table class="w-full border-collapse text-start text-sm" :aria-label="`${data.database.name} / ${data.view.name}`">
        <thead class="bg-elevated/50">
          <tr>
            <th scope="col" class="min-w-44 border-b border-e border-default px-3 py-2 text-start text-xs font-medium text-muted">Title</th>
            <th v-for="field in fields" :key="field.id" scope="col" class="min-w-32 border-b border-e border-default px-3 py-2 text-start text-xs font-medium text-muted">{{ field.name }}</th>
          </tr>
        </thead>
        <tbody class="divide-y divide-default">
          <tr v-for="item in rows" :key="item.id" class="hover:bg-elevated/40">
            <td class="border-e border-default px-3 py-2">
              <NuxtLink :to="itemPath(item.id)" class="flex items-center gap-1.5 font-medium text-highlighted hover:underline">
                <span v-if="item.icon">{{ item.icon }}</span>
                <UIcon v-else-if="item.hasContent" name="i-ph-file-text" class="size-3.5 shrink-0 text-dimmed" />
                <span class="truncate">{{ item.title }}</span>
              </NuxtLink>
            </td>
            <td v-for="field in fields" :key="field.id" class="group border-e border-default last:border-e-0">
              <DataFieldEditor
                v-if="writable"
                :field="field"
                :value="item.values[field.id]"
                :item-id="item.id"
                :members="members"
                :linked="data.linked"
                :attachments="attachments"
                cell
                @update="edits.update(item, { values: { [field.id]: $event } })"
                @attached="rememberAttachment"
              />
              <DataFieldValue v-else :field="field" :value="item.values[field.id]" :members="membersById" :linked="data.linked" :attachments="attachments" placeholder class="px-3 py-2" />
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <!-- BOARD LAYOUT -->
    <div v-else-if="data.view.layout === 'board'" class="overflow-x-auto p-3">
      <div class="flex min-w-max gap-3">
        <section v-for="group in boardGroups" :key="group.key" class="w-64 shrink-0 rounded-lg bg-muted/50 p-2">
          <header class="mb-2 flex items-center gap-2 px-1 text-xs font-medium">
            <span v-if="boardField && group.key" class="rounded-md border px-1.5 py-0.5" :class="optionBadgeClass(boardField, group.key)">{{ group.label }}</span>
            <span v-else class="text-muted">{{ group.label }}</span>
            <span class="text-dimmed">{{ group.items.length }}</span>
          </header>
          <div class="space-y-2">
            <NuxtLink
              v-for="item in group.items"
              :key="item.id"
              :to="itemPath(item.id)"
              class="block overflow-hidden rounded-md border border-default bg-default shadow-xs hover:bg-elevated/60"
            >
              <template v-if="cardCoverFor(item, data.database.fields, attachments, data.view.config.cardCover)">
                <div
                  v-if="cardCoverFor(item, data.database.fields, attachments, data.view.config.cardCover)?.kind === 'gradient'"
                  class="h-20 w-full"
                  :style="{ background: (cardCoverFor(item, data.database.fields, attachments, data.view.config.cardCover) as { css: string }).css }"
                />
                <img
                  v-else
                  :src="serverUrl((cardCoverFor(item, data.database.fields, attachments, data.view.config.cardCover) as { src: string }).src)"
                  alt=""
                  class="h-24 w-full object-cover"
                >
              </template>
              <div class="p-2.5">
                <p class="truncate text-sm font-medium text-highlighted">{{ item.icon ? `${item.icon} ` : '' }}{{ item.title }}</p>
                <div class="mt-1.5 flex flex-wrap gap-1">
                  <DataFieldValue
                    v-for="field in fields.filter(f => f.id !== boardField?.id).slice(0, 2)"
                    :key="field.id"
                    :field="field"
                    :value="item.values[field.id]"
                    :members="membersById"
                    :linked="data.linked"
                    :attachments="attachments"
                  />
                </div>
              </div>
            </NuxtLink>
          </div>
          <UButton
            v-if="writable && boardField"
            label="New"
            icon="i-ph-plus"
            size="xs"
            color="neutral"
            variant="ghost"
            block
            class="mt-2 justify-start"
            @click="quickAdd(group.key ? { [boardField.id]: group.key } : {})"
          />
        </section>
      </div>
    </div>

    <!-- GALLERY LAYOUT -->
    <div v-else-if="data.view.layout === 'gallery'" class="p-3">
      <ul class="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <li v-for="item in rows" :key="item.id">
          <NuxtLink :to="itemPath(item.id)" class="flex h-full flex-col overflow-hidden rounded-lg border border-default bg-default hover:bg-elevated/60">
            <template v-if="cardCoverFor(item, data.database.fields, attachments, data.view.config.cardCover)">
              <div
                v-if="cardCoverFor(item, data.database.fields, attachments, data.view.config.cardCover)?.kind === 'gradient'"
                class="aspect-[16/9] w-full"
                :style="{ background: (cardCoverFor(item, data.database.fields, attachments, data.view.config.cardCover) as { css: string }).css }"
              />
              <img
                v-else
                :src="serverUrl((cardCoverFor(item, data.database.fields, attachments, data.view.config.cardCover) as { src: string }).src)"
                alt=""
                class="aspect-[16/9] w-full object-cover"
              >
            </template>
            <div class="flex flex-1 flex-col gap-1.5 p-3">
              <p class="truncate text-sm font-medium text-highlighted">{{ item.icon ? `${item.icon} ` : '' }}{{ item.title }}</p>
              <div class="flex flex-wrap gap-1.5 text-xs">
                <DataFieldValue v-for="field in fields.slice(0, 3)" :key="field.id" :field="field" :value="item.values[field.id]" :members="membersById" :linked="data.linked" :attachments="attachments" />
              </div>
            </div>
          </NuxtLink>
        </li>
      </ul>
    </div>

    <!-- LIST & CALENDAR FALLBACK LAYOUT -->
    <div v-else class="divide-y divide-default">
      <NuxtLink v-for="item in rows" :key="item.id" :to="itemPath(item.id)" class="flex items-center gap-3 px-3 py-2.5 text-sm hover:bg-elevated/60">
        <span v-if="item.icon">{{ item.icon }}</span>
        <UIcon v-else name="i-ph-file-text" class="size-4 shrink-0 text-dimmed" />
        <span class="min-w-0 flex-1 truncate font-medium text-highlighted">{{ item.title }}</span>
        <span v-for="field in fields.slice(0, 3)" :key="field.id" class="hidden max-w-40 sm:block">
          <DataFieldValue :field="field" :value="item.values[field.id]" :members="membersById" :linked="data.linked" :attachments="attachments" />
        </span>
      </NuxtLink>
    </div>

    <div v-if="data.total > pageSize" class="flex items-center justify-end gap-2 border-t border-default px-3 py-1">
      <UButton aria-label="Previous page" icon="i-ph-caret-left" :disabled="page === 1 || edits.isDirty()" size="xs" variant="ghost" color="neutral" @click="page--" />
      <span class="text-xs text-muted">{{ page }} / {{ Math.ceil(data.total / pageSize) }}</span>
      <UButton aria-label="Next page" icon="i-ph-caret-right" :disabled="page * pageSize >= data.total || edits.isDirty()" size="xs" variant="ghost" color="neutral" @click="page++" />
    </div>
  </div>
  <p v-else class="px-3 pb-3 text-sm text-muted">This database view is unavailable.</p>
</template>
