<script setup lang="ts">
import { errorMessage } from '#imports'
import { useQuery, useQueryClient } from '@tanstack/vue-query'
import { Permission } from '~~/shared/permissions'
import { itemPath } from '~~/shared/data-items'
import type { DatabaseItemDTO, DatabasePageDTO, MemberDTO } from '~~/shared/types'

const props = defineProps<{ databaseId: string; viewId: string }>()
const { api } = useApi()
const { serverId } = useServer()
const { can } = useRoleGrants()
const qc = useQueryClient()
const page = ref(1)
const pageSize = 15
const key = computed(() => ['embedded-table', serverId.value, props.databaseId, props.viewId, page.value])
const table = useQuery({
  queryKey: key,
  queryFn: () => api<DatabasePageDTO>(`/api/databases/${encodeURIComponent(props.databaseId)}`, {
    query: { view: props.viewId, page: page.value, pageSize },
  }),
})
const data = computed(() => table.data.value)
const fields = computed(() => {
  if (!data.value) return []
  const { database, view } = data.value
  const visible = view.config.visibleFieldIds
  return visible === null ? database.fields : visible.flatMap(id => database.fields.filter(field => field.id === id))
})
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
  } catch (error) {
    const edit = edits.edits.get(item.id)
    if (edit) edit.error = error
  }
}
</script>

<template>
  <div v-if="table.isPending.value" class="p-3"><LayoutSkeleton variant="table" /></div>
  <LayoutLoadError v-else-if="table.error.value" class="p-3" inline message="Could not load this table." :retry="table.refetch" />
  <div v-else-if="data?.view.id === viewId && data.view.layout === 'table'">
    <h3 class="border-b border-default px-3 py-2 text-sm font-medium">{{ data.database.name }} / {{ data.view.name }}</h3>
    <UAlert v-for="edit in failed" :key="edit.item.id" class="m-2" color="error" :title="`${edit.item.title}: changes not saved`" :description="errorMessage(edit.error)">
      <template #actions>
        <UButton label="Retry" size="xs" @click="retry(edit.item)" />
        <UButton label="Discard changes" size="xs" color="neutral" variant="ghost" @click="edits.discard(edit.item)" />
      </template>
    </UAlert>
    <p v-if="!rows.length" class="px-3 py-4 text-sm text-muted">No records in this view.</p>
    <div v-else class="overflow-x-auto">
      <table class="w-full border-collapse text-start text-sm" :aria-label="`${data.database.name} / ${data.view.name}`">
        <thead class="bg-elevated/50">
          <tr>
            <th scope="col" class="min-w-40 px-3 py-2 text-start">Title</th>
            <th v-for="field in fields" :key="field.id" scope="col" class="min-w-32 px-3 py-2 text-start">{{ field.name }}</th>
          </tr>
        </thead>
        <tbody class="divide-y divide-default">
          <tr v-for="item in rows" :key="item.id">
            <td class="px-3 py-2"><NuxtLink :to="itemPath(item.id)" class="hover:underline">{{ item.title }}</NuxtLink></td>
            <td v-for="field in fields" :key="field.id" class="group">
              <DataFieldEditor v-if="writable" :field="field" :value="item.values[field.id]" :members="members" :linked="data.linked" cell @update="edits.update(item, { values: { [field.id]: $event } })" />
              <DataFieldValue v-else :field="field" :value="item.values[field.id]" :members="membersById" :linked="data.linked" placeholder class="px-3 py-2" />
            </td>
          </tr>
        </tbody>
      </table>
    </div>
    <div v-if="data.total > pageSize" class="flex items-center justify-end gap-2 border-t border-default px-3 py-1">
      <UButton aria-label="Previous page" icon="i-ph-caret-left" :disabled="page === 1 || edits.isDirty()" size="xs" variant="ghost" color="neutral" @click="page--" />
      <span class="text-sm text-muted">{{ page }} / {{ Math.ceil(data.total / pageSize) }}</span>
      <UButton aria-label="Next page" icon="i-ph-caret-right" :disabled="page * pageSize >= data.total || edits.isDirty()" size="xs" variant="ghost" color="neutral" @click="page++" />
    </div>
  </div>
  <p v-else class="px-3 pb-3 text-sm text-muted">This table view is unavailable.</p>
</template>
