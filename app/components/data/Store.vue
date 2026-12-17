<script setup lang="ts">
import { useQuery, useQueryClient } from '@tanstack/vue-query'
import { refDebounced } from '@vueuse/core'
import { fieldIcon, fieldTypeLabel } from '~/utils/database-fields'
import { Permission } from '~~/shared/permissions'
import { columnTypes, type StoreCell, type StoreCommand, type StoreField, type StorePage, type StoreRow } from '~~/shared/data-store'

const props = defineProps<{ storeId: string; name?: string }>()
const { api } = useApi()
const { can } = useRoleGrants()
const manage = computed(() => can(Permission.manageDatabases))
const write = computed(() => can(Permission.writeData))
const qc = useQueryClient()
const route = useRoute()
const url = '/api/data-stores/' + encodeURIComponent(props.storeId)
const tableId = computed(() => typeof route.query.table === 'string' ? route.query.table : undefined)
const search = ref('')
const prefix = refDebounced(search, 220)
const sort = ref('id')
const direction = ref<'asc' | 'desc'>('desc')
const cursors = ref<string[]>([])
const query = computed(() => ({
  table: tableId.value, prefix: prefix.value, sort: prefix.value ? 'title' : sort.value,
  direction: direction.value, after: cursors.value.at(-1),
}))
const result = useQuery({
  queryKey: computed(() => ['store', url, query.value]),
  queryFn: () => api<StorePage>(url, { query: query.value }),
  retry: (count, err) => count < 2 && errorMessage(err).startsWith('Restoring'),
  refetchInterval: 15000,
})
const page = computed(() => result.data.value)
const table = computed(() => page.value?.tables.find(t => t.id === page.value?.table))
const tabs = computed(() => page.value?.tables.map(t => ({ label: t.name, value: t.id, icon: 'i-ph-table' })) ?? [])
const headers = computed(() => [{ id: 'title', name: 'Name', type: 'text' as const }, ...table.value?.fields ?? []])
const targetOptions = computed(() => tabs.value.map(({ label, value }) => ({ label, value })))
const toast = useToast()
async function trash() {
  if (busy.value) return
  busy.value = true
  try {
    await api(url, { method: 'DELETE' })
    await navigateTo('/data')
    qc.removeQueries({ queryKey: ['store', url] })
    await qc.invalidateQueries({ queryKey: ['data-resources'] })
    toast.add({ title: 'Database moved to Trash' })
  }
  catch (error) { toast.add({ title: errorMessage(error), color: 'error' }) }
  finally { busy.value = false }
}

function select(id: string) {
  return navigateTo({ path: '/databases', query: { store: props.storeId, table: id } })
}
function order(id: string) {
  direction.value = sort.value === id && direction.value === 'asc' ? 'desc' : 'asc'
  sort.value = id
}
watch([prefix, sort, direction], () => { cursors.value = [] }, { flush: 'sync' })
watch(tableId, () => {
  search.value = ''
  sort.value = 'id'
  direction.value = 'desc'
  cursors.value = []
  dialog.value = null
})
function display(row: StoreRow, id: string) {
  if (id === 'title') return row.title
  const value = row.values[id]
  if (typeof value === 'boolean') return value ? 'Yes' : 'No'
  if (typeof value === 'string' && table.value?.fields.find(f => f.id === id)?.target) return page.value?.labels[value] ?? 'Unavailable'
  return value ?? ''
}

type Dialog = 'table' | 'column' | 'rename' | 'row' | 'delete'
const dialog = ref<Dialog | null>(null)
const opened = computed({ get: () => Boolean(dialog.value), set: open => { if (!open) dialog.value = null } })
const busy = ref(false)
const label = ref('')
const fieldType = ref<StoreField['type']>('text')
const target = ref('')
const editField = ref<StoreField>()
const editRow = ref<StoreRow>()
const values = ref<Record<string, StoreCell>>({})
const request = ref('')
const dialogTitle = computed(() => {
  if (dialog.value === 'row') return editRow.value ? 'Edit row' : 'New row'
  if (dialog.value === 'delete') return 'Delete row?'
  if (dialog.value === 'rename') return editField.value ? 'Rename field' : 'Rename table'
  return dialog.value === 'column' ? 'New field' : 'New table'
})
function open(kind: Dialog, row?: StoreRow, field?: StoreField) {
  dialog.value = kind
  editRow.value = row
  editField.value = field
  label.value = row?.title ?? (kind === 'rename' ? (field?.name ?? table.value?.name ?? '') : '')
  fieldType.value = 'text'
  target.value = table.value?.id ?? ''
  values.value = { ...row?.values }
  request.value = crypto.randomUUID()
}
function command(id: string): StoreCommand {
  const row = editRow.value
  const name = label.value.trim()
  if (dialog.value === 'table') return { op: 'table', name }
  if (dialog.value === 'rename') return { op: 'rename', table: id, name, field: editField.value?.id }
  if (dialog.value === 'column') return { op: 'column', name, type: fieldType.value, table: id, target: fieldType.value === 'relation' ? target.value : undefined }
  if (dialog.value === 'delete' && row) return { op: 'delete', table: id, id: row.id, version: row.version }
  const data = { title: name, table: id, values: values.value }
  return row ? { ...data, op: 'update', id: row.id, version: row.version } : { ...data, op: 'insert', request: request.value }
}

async function save() {
  if (!dialog.value || !table.value || busy.value || !label.value.trim()) return
  busy.value = true
  const body = command(table.value.id)
  const path = ['table', 'column', 'rename'].includes(body.op) ? '/schema' : '/rows'
  try {
    const { id } = await api<{ id: string }>(url + path, { method: 'POST', body })
    dialog.value = null
    if (body.op === 'insert') {
      search.value = ''
      sort.value = 'id'
      direction.value = 'desc'
      cursors.value = []
    }
    if (body.op === 'delete' && page.value?.rows.length === 1) cursors.value.pop()
    await qc.invalidateQueries({ queryKey: ['store', url] })
    if (body.op === 'table' && route.query.store === props.storeId) await select(id)
  }
  catch (error) {
    toast.add({ title: errorMessage(error), color: 'error' })
    await result.refetch()
  }
  finally { busy.value = false }
}
function input(field: StoreField, raw: string | number) {
  values.value[field.id] = raw === '' ? null : field.type === 'number' ? Number(raw) : String(raw)
}
</script>

<template>
  <div class="flex h-full min-h-0 min-w-0 flex-col">
    <LayoutPageHeader icon="i-ph-database" :crumbs="[{ label: 'Data', to: '/data' }, { label: name || 'Database' }]" :loading="result.isFetching.value">
      <template #actions>
        <UDropdownMenu v-if="manage" :items="[{ label: 'Move database to Trash', icon: 'i-ph-trash', color: 'error', onSelect: trash }]">
          <UButton aria-label="Database options" icon="i-ph-dots-three" color="neutral" variant="ghost" />
        </UDropdownMenu>
        <UButton v-if="write" label="New row" icon="i-ph-plus" :disabled="!table" @click="open('row')" />
      </template>
    </LayoutPageHeader>
    <LayoutViewToolbar v-if="table" :model-value="table.id" :items="tabs" label="Tables" @update:model-value="select">
      <template #view-actions>
        <UButton v-if="manage" icon="i-ph-plus" color="neutral" variant="ghost" aria-label="New table" title="New table" @click="open('table')" />
        <UButton v-if="manage" icon="i-ph-pencil-simple" color="neutral" variant="ghost" aria-label="Rename table" title="Rename table" @click="open('rename')" />
      </template>
    </LayoutViewToolbar>
    <div class="flex flex-wrap items-center gap-2 border-b border-default px-4 py-2">
      <UInput v-model="search" type="search" placeholder="Name starts with…" aria-label="Search by name" icon="i-ph-magnifying-glass" class="w-44 max-w-full" size="sm" :maxlength="500" />
      <UButton v-if="manage" class="ms-auto" size="sm" color="neutral" variant="ghost" label="Add field" icon="i-ph-plus" :disabled="!table" @click="open('column')" />
    </div>
    <div v-if="result.error.value" class="p-4">
      <LayoutLoadError :message="errorMessage(result.error.value)" :retry="result.refetch" />
      <UButton v-if="cursors.length" label="First page" variant="ghost" @click="cursors = []" />
    </div>
    <LayoutSkeleton v-else-if="!page" variant="nav" :rows="4" />
    <div v-else class="min-h-0 flex-1 overflow-auto">
      <table class="w-full border-collapse text-left text-sm">
        <thead class="sticky top-0 z-10 bg-default text-muted">
          <tr>
            <th v-for="header in headers" :key="header.id" class="min-w-40 border-e border-b border-default px-3 py-1 font-medium">
              <div class="flex items-center gap-1">
                <button class="flex flex-1 items-center gap-1 py-1.5 text-left" :disabled="!!prefix && header.id !== 'title'" @click="order(header.id)">
                  <UIcon :name="fieldIcon(header.type)" class="size-4 shrink-0 text-dimmed" />
                  {{ header.name }}
                  <UIcon v-if="query.sort === header.id" :name="direction === 'asc' ? 'i-ph-arrow-up' : 'i-ph-arrow-down'" />
                </button>
                <UButton v-if="manage && header.id !== 'title'" icon="i-ph-pencil-simple" size="xs" variant="ghost" color="neutral" :aria-label="'Rename ' + header.name" @click="open('rename', undefined, table?.fields.find(f => f.id === header.id))" />
              </div>
            </th>
            <th v-if="write" class="w-20 border-b border-default"><span class="sr-only">Actions</span></th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="row in page.rows" :key="row.id" class="border-b border-default hover:bg-elevated/60">
            <td v-for="header in headers" :key="header.id" class="max-w-80 truncate border-e border-default px-3 py-2">
              <button v-if="write && header.id === 'title'" class="block w-full truncate text-left font-medium hover:underline" @click="open('row', row)">{{ row.title }}</button>
              <UBadge v-else-if="header.type === 'relation' && row.values[header.id]" icon="i-ph-link-simple" color="neutral" variant="subtle" class="max-w-full truncate">{{ display(row, header.id) }}</UBadge>
              <template v-else>{{ display(row, header.id) }}</template>
            </td>
            <td v-if="write" class="whitespace-nowrap px-2">
              <UButton icon="i-ph-pencil-simple" :aria-label="'Edit ' + row.title" color="neutral" variant="ghost" size="sm" @click="open('row', row)" />
              <UButton icon="i-ph-trash" :aria-label="'Delete ' + row.title" color="neutral" variant="ghost" size="sm" @click="open('delete', row)" />
            </td>
          </tr>
        </tbody>
      </table>
      <LayoutEmptyState v-if="!page.rows.length" icon="i-ph-table" :title="prefix ? 'No matching rows' : 'No rows yet'" :description="prefix ? 'Try another name.' : write ? 'Add a row to this table.' : 'Rows will appear here.'">
        <UButton v-if="write && !prefix" label="Add first row" icon="i-ph-plus" @click="open('row')" />
      </LayoutEmptyState>
    </div>
    <div v-if="page && (cursors.length || page.next)" class="flex items-center justify-end gap-2 border-t border-default p-2 text-sm text-muted">
      <UButton color="neutral" variant="ghost" icon="i-ph-caret-left" aria-label="Previous page" :disabled="!cursors.length" @click="cursors.pop()" />
      Page {{ cursors.length + 1 }}
      <UButton color="neutral" variant="ghost" icon="i-ph-caret-right" aria-label="Next page" :disabled="!page.next" @click="page.next && cursors.push(page.next)" />
    </div>
    <UModal v-model:open="opened" :title="dialogTitle" :dismissible="!busy">
      <template #body>
        <form id="store-change" class="space-y-4" @submit.prevent="save">
          <p v-if="dialog === 'delete'">Permanently delete “{{ label }}” from {{ table?.name }}?</p>
          <UFormField v-else label="Name"><UInput v-model="label" required autofocus :maxlength="dialog === 'row' ? 500 : 80" class="w-full" /></UFormField>
          <template v-if="dialog === 'column'">
            <UFormField label="Type">
              <USelect v-model="fieldType" :items="columnTypes.map(value => ({ label: fieldTypeLabel(value), icon: fieldIcon(value), value }))" class="w-full" />
            </UFormField>
            <UFormField v-if="fieldType === 'relation'" label="Link to table"><USelect v-model="target" :items="targetOptions" class="w-full" /></UFormField>
          </template>
          <template v-if="dialog === 'row'">
            <UFormField v-for="field in table?.fields" :key="field.id" :label="field.name">
              <DataStoreRelation v-if="field.target" v-model="values[field.id]" :url="url" :target="field.target" :labels="page?.labels ?? {}" />
              <UCheckbox v-else-if="field.type === 'boolean'" :model-value="values[field.id] === true" :aria-label="field.name" @update:model-value="values[field.id] = !!$event" />
              <UInput v-else :model-value="String(values[field.id] ?? '')" :type="field.type" :step="field.type === 'number' ? 'any' : undefined" :maxlength="4096" class="w-full" @update:model-value="input(field, $event)" />
            </UFormField>
          </template>
        </form>
      </template>
      <template #footer>
        <UButton label="Cancel" color="neutral" variant="ghost" :disabled="busy" @click="opened = false" />
        <UButton type="submit" form="store-change" :color="dialog === 'delete' ? 'error' : 'primary'" :label="dialog === 'delete' ? 'Delete' : 'Save'" :disabled="!label.trim()" :loading="busy" />
      </template>
    </UModal>
  </div>
</template>
