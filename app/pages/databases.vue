<script setup lang="ts">
import { dataTemplates, dataTemplateFields } from '~~/shared/data-templates'
import { navigateTo, errorMessage } from '#imports'
import type { DropdownMenuItem } from '@nuxt/ui'
import { useQuery, useQueryClient } from '@tanstack/vue-query'
import { Permission } from '~~/shared/permissions'
import { refDebounced } from '@vueuse/core'
import { DatabaseColumnWidth, DatabaseOptionColors, defaultDatabaseViewConfig, hasFieldOptions, type DatabaseColumnSummary, type DatabaseFieldType, type DatabaseOptionColor, type DatabaseValue, type DatabaseViewConfig, type DatabaseViewFilter, type DatabaseViewLayout, type DatabaseViewSort } from '~~/shared/database'
import { itemPath, type ItemAttachmentDTO } from '~~/shared/data-items'
import { databasePath } from '~~/shared/paths'
import type { DataResourcesDTO, DatabaseDTO, DatabaseFieldDTO, DatabaseItemDTO, DatabasePageDTO, DatabaseViewDTO, LinkedRecordDTO, MemberDTO, PublicUser } from '~~/shared/types'
import { cardCoverFor, fieldIcon, fieldTypeChoices, filterComplete, filterNeedsValue, filterValueFor, OPTION_COLOR_DOTS, optionBadgeClass, optionColorFor, viewIcon, viewLayoutChoices, type EditableViewFilter } from '~/utils/database-fields'

definePageMeta({ layout: 'server', middleware: ['auth', 'manage-databases'] })

const { serverId } = useServer()
const { can } = useRoleGrants()
const isMobile = useIsMobile()
const { api, serverUrl } = useApi()
const route = useRoute()
const nav = useNavActions()
const qc = useQueryClient()
const toast = useToast()
const { setPeek } = useRightPanelContext()

const showArchived = computed({
  get: () => route.query.archived === '1',
  set: value => void navigateTo(databasePath(null, value)),
})
const selectedDatabaseId = computed({
  get: () => String(route.query.database || '') || null,
  set: value => void navigateTo(databasePath(value, showArchived.value)),
})
const selectedViewId = computed(() => String(route.query.view || '') || null)
/** A record opened as a page keeps its id in the URL, so a link to it opens it. */
const selectedRecordId = computed({
  get: () => String(route.query.record || '') || null,
  set: value => void navigateTo(databasePath(selectedDatabaseId.value, showArchived.value, selectedViewId.value, value), { replace: Boolean(value) === Boolean(selectedRecordId.value) }),
})
const resourcesQ = useQuery({
  queryKey: computed(() => ['data-resources', serverId.value]),
  queryFn: () => api<DataResourcesDTO>(`/api/servers/${serverId.value}/data-resources`),
  enabled: computed(() => Boolean(serverId.value)),
  refetchInterval: 10_000,
})
const allDatabases = computed(() => resourcesQ.data.value?.databases ?? [])
const databases = computed(() => allDatabases.value.filter(database => Boolean(database.archivedAt) === showArchived.value))
const activeDatabaseSummary = computed(() => databases.value.find(database => database.id === selectedDatabaseId.value) ?? databases.value[0] ?? null)

const tableTabs = computed(() => databases.value
  .filter(table => (table.storeId ?? table.id) === (activeDatabaseSummary.value?.storeId ?? activeDatabaseSummary.value?.id))
  .map(table => ({ value: table.id, label: table.name, icon: 'i-ph-table' })))
const siblingStoreId = ref<string>()
function createSibling() {
  openCreateDatabase()
  siblingStoreId.value = activeDatabaseSummary.value?.storeId ?? activeDatabaseSummary.value?.id
}

const search = ref('')
const debouncedSearch = refDebounced(search, 250)
const page = ref(1)
const pageSize = 100
const groupPages = ref<Record<string, number>>({})
const calendarCursor = ref(new Date(new Date().getFullYear(), new Date().getMonth(), 1))
function localDateKey(date: Date) {
  const year = String(date.getFullYear())
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}
const calendarRange = computed(() => {
  const from = new Date(calendarCursor.value.getFullYear(), calendarCursor.value.getMonth(), 1)
  from.setDate(from.getDate() - from.getDay())
  const to = new Date(from)
  to.setDate(from.getDate() + 41)
  return { from: localDateKey(from), to: localDateKey(to) }
})
/** Local ad-hoc filters/sorts for readers without Manage data permission. */
const localFilters = ref<DatabaseViewFilter[] | null>(null)
const localSorts = ref<DatabaseViewSort[] | null>(null)
watch([() => activeDatabaseSummary.value?.id, selectedViewId], () => {
  localFilters.value = null
  localSorts.value = null
})

const databaseKey = computed(() => ['database', activeDatabaseSummary.value?.id, selectedViewId.value, debouncedSearch.value, page.value, JSON.stringify(groupPages.value), calendarRange.value.from, calendarRange.value.to, JSON.stringify(localFilters.value), JSON.stringify(localSorts.value)] as const)
const databaseQ = useQuery({
  queryKey: databaseKey,
  queryFn: () => api<DatabasePageDTO>(`/api/databases/${activeDatabaseSummary.value!.id}`, {
    query: {
      view: selectedViewId.value || undefined,
      search: debouncedSearch.value,
      page: page.value,
      pageSize,
      groupPages: JSON.stringify(groupPages.value),
      dateFrom: calendarRange.value.from,
      dateTo: calendarRange.value.to,
      filters: localFilters.value ? JSON.stringify(localFilters.value) : undefined,
      sorts: localSorts.value ? JSON.stringify(localSorts.value) : undefined,
    },
  }),
  enabled: computed(() => Boolean(activeDatabaseSummary.value?.id)),
  refetchInterval: 10_000,
  // Opening a database without a view in the URL loads its first view, and the
  // page then adds that view to the URL. Keep the table on screen through it.
  placeholderData: previous => previous?.database.id === activeDatabaseSummary.value?.id && previous?.view.id === selectedViewId.value ? previous : undefined,
})
const activeDatabase = computed<DatabaseDTO | null>(() => databaseQ.data.value
  ? { ...databaseQ.data.value.database, items: databaseQ.data.value.items }
  : null)
const views = computed(() => databaseQ.data.value?.views ?? [])
const activeView = computed(() => databaseQ.data.value?.view ?? null)
// Keep the view tabs available while the next page of records is loading.
const viewTabs = computed(() => (databaseQ.data.value?.views ?? activeDatabaseSummary.value?.views ?? []).map(view => ({
  value: view.id, label: view.name, icon: viewIcon(view.layout),
})))
const activeViewTab = computed(() => viewTabs.value.find(view => view.value === selectedViewId.value)?.value ?? activeView.value?.id ?? viewTabs.value[0]?.value ?? '')

function selectView(viewId: string) {
  const database = activeDatabaseSummary.value
  if (database && viewId !== activeViewTab.value) void navigateTo(databasePath(database.id, showArchived.value, viewId))
}

const membersQ = useQuery({
  queryKey: computed(() => ['members', serverId.value]),
  queryFn: () => api<{ members: MemberDTO[] }>(`/api/servers/${serverId.value}/members`),
  enabled: computed(() => Boolean(serverId.value)),
})
const members = computed(() => membersQ.data.value?.members ?? [])
const membersById = computed<Record<string, PublicUser>>(() => Object.fromEntries(members.value.map(member => [member.user.id, member.user])))
/** Titles of linked records: the page's, plus records picked here before the next load. */
const linkedCache = ref<Record<string, LinkedRecordDTO>>({})
const linked = computed<Record<string, LinkedRecordDTO>>(() => ({ ...databaseQ.data.value?.linked, ...linkedCache.value }))
function rememberLinked(records: LinkedRecordDTO[]) {
  if (records.length) linkedCache.value = { ...linkedCache.value, ...Object.fromEntries(records.map(record => [record.id, record])) }
}
const attachmentCache = ref<Record<string, ItemAttachmentDTO>>({})
const attachments = computed<Record<string, ItemAttachmentDTO>>(() => ({ ...databaseQ.data.value?.attachments, ...attachmentCache.value }))
function rememberAttachment(attachment: ItemAttachmentDTO) {
  attachmentCache.value = { ...attachmentCache.value, [attachment.id]: attachment }
}

/** Keep Global Right Panel aware of the active database & view. */
watch([activeDatabase, activeView], ([db, view]) => {
  if (!db) return
  setPeek({
    kind: 'data',
    title: db.name,
    subtitle: view ? `${view.name} (${view.layout})` : 'Database',
    path: databasePath(db.id, showArchived.value, view?.id),
    actions: [
      { label: 'Analyze this database', icon: 'i-ph-sparkle', prompt: `Read records from database "${db.name}" (${db.id}) and summarize key patterns.` },
    ],
  })
}, { immediate: true })
onBeforeUnmount(() => setPeek(null))
const localVisibleFieldIds = ref<string[] | null>(null)
const visibleFields = computed(() => {
  const fields = activeDatabase.value?.fields ?? []
  const visible = localVisibleFieldIds.value ?? activeView.value?.config.visibleFieldIds
  return visible === null || visible === undefined ? fields : fields.filter(field => visible.includes(field.id))
})
/**
 * Column widths belong to the view, like Notion. Dragging updates them locally;
 * the view saves once the drag settles, and polls do not undo a width mid-drag.
 */
const columnWidths = ref<Record<string, number>>({})
let widthsDirty = false
let widthTimer: ReturnType<typeof setTimeout> | undefined
watch(() => activeView.value?.config.columnWidths, (widths) => {
  if (!widthsDirty) columnWidths.value = { ...widths }
}, { immediate: true })
watch(() => activeView.value?.id, () => {
  clearTimeout(widthTimer)
  widthsDirty = false
  columnWidths.value = { ...activeView.value?.config.columnWidths }
})
function columnWidth(key: string) {
  return columnWidths.value[key] ?? (key === 'title' ? DatabaseColumnWidth.title : DatabaseColumnWidth.field)
}
function setColumnWidth(key: string, width: number) {
  widthsDirty = true
  columnWidths.value = { ...columnWidths.value, [key]: Math.round(width) }
}
const tableWidth = computed(() => 80 + 40 + columnWidth('title') + visibleFields.value.reduce((sum, field) => sum + columnWidth(field.id), 0))

function saveColumnWidths() {
  clearTimeout(widthTimer)
  widthTimer = setTimeout(() => void persistColumnWidths(), 400)
}

async function persistColumnWidths(retry = true) {
  const view = activeView.value
  if (!view) return
  try {
    const { view: saved } = await api<{ view: DatabaseViewDTO }>(`/api/database-views/${view.id}`, {
      method: 'PATCH',
      body: { config: { ...view.config, columnWidths: { ...columnWidths.value } }, version: view.version },
    })
    qc.setQueryData<DatabasePageDTO>(databaseKey.value, old => old
      ? { ...old, view: old.view.id === saved.id ? saved : old.view, views: old.views.map(candidate => candidate.id === saved.id ? saved : candidate) }
      : old)
    widthsDirty = false
  }
  catch (error) {
    // The view changed elsewhere, for example a filter; widths apply on top of it.
    if (retry && isConflict(error)) {
      await databaseQ.refetch()
      return persistColumnWidths(false)
    }
    widthsDirty = false
    toast.add({ title: errorMessage(error), color: 'error' })
  }
}

const saving = ref(false)
/**
 * Records created in this view stay in it until you leave, even when they do not
 * match its filters, like Notion. Otherwise a new record would vanish on the next poll.
 */
const createdHere = ref(new Map<string, DatabaseItemDTO>())
// Separate sources compare by value; one getter returning an array would fire on every poll.
watch([() => activeDatabaseSummary.value?.id, selectedViewId, showArchived], () => {
  createdHere.value = new Map()
  localVisibleFieldIds.value = null
})

/** Replaces one record in the loaded page without reloading the database. */
function putItem(item: DatabaseItemDTO) {
  if (createdHere.value.has(item.id)) createdHere.value = new Map(createdHere.value).set(item.id, item)
  qc.setQueryData<DatabasePageDTO>(databaseKey.value, old => old
    ? { ...old, items: old.items.map(candidate => candidate.id === item.id ? item : candidate) }
    : old)
}

function isConflict(error: unknown) {
  return (error as { statusCode?: number, status?: number })?.statusCode === 409
    || (error as { status?: number })?.status === 409
}

const rowEdits = useDatabaseEdits(
  async (id, patch) => {
    const send = (version: number) => api<{ item: DatabaseItemDTO }>(`/api/items/${id}/properties`, { method: 'PATCH', body: { ...patch, version } })
    try {
      return (await send(patch.version)).item
    }
    catch (error) {
      // Someone else saved this record first. Edits are per field, so apply this
      // change on top of the latest version once instead of stranding it.
      if (!isConflict(error)) throw error
      const latest = (await databaseQ.refetch()).data?.items.find(candidate => candidate.id === id)
      if (!latest) throw error
      return (await send(latest.version)).item
    }
  },
  // The saved record comes back with the response; the 10-second poll covers other changes.
  item => putItem(item),
)
async function flushRecordEdits() {
  return await newRecords.flush() && await rowEdits.flush()
}
onBeforeRouteUpdate(flushRecordEdits)
onBeforeRouteLeave(flushRecordEdits)
function beforeUnload(event: BeforeUnloadEvent) {
  if (!newRecords.pending.value.length && !rowEdits.isDirty()) return
  event.preventDefault()
  event.returnValue = ''
}
onMounted(() => window.addEventListener('beforeunload', beforeUnload))
onBeforeUnmount(() => window.removeEventListener('beforeunload', beforeUnload))

async function retryItem(item: DatabaseItemDTO) {
  const result = await databaseQ.refetch()
  const latest = result.data?.items.find(candidate => candidate.id === item.id)
  if (result.error || !latest) {
    toast.add({ title: result.error ? errorMessage(result.error) : 'This record is no longer available.', color: 'error' })
    return
  }
  await rowEdits.retry(latest)
}

const showDatabaseForm = ref(false)
const databaseName = ref('')
const databaseTemplate = ref('empty')
const editingDatabaseId = ref<string | null>(null)
const showFieldForm = ref(false)
const fieldName = ref('')
const fieldType = ref<DatabaseFieldType>('text')
const fieldOptions = ref('')
const fieldOptionColors = ref<Record<string, DatabaseOptionColor>>({})
const fieldRelationDatabaseId = ref('')
const editingFieldId = ref<string | null>(null)
const parsedFieldOptions = computed(() => fieldOptions.value.split(',').map(option => option.trim()).filter(Boolean))
/** Databases a relation may point at, this one included. */
const relationTargets = computed(() => allDatabases.value.filter(database => !database.archivedAt).map(database => ({ label: database.name, value: database.id })))
const showViewForm = ref(false)
const editingViewId = ref<string | null>(null)
const viewName = ref('')
const viewLayout = ref<DatabaseViewLayout>('table')
const viewVisibleFieldIds = ref<string[]>([])
const viewSorts = ref<DatabaseViewSort[]>([])
const viewFilters = ref<EditableViewFilter[]>([])
const viewGroupFieldId = ref('')
const viewDateFieldId = ref('')
const viewCardCover = ref('auto')
const showConfirm = ref(false)
const confirmTitle = ref('')
const confirmAction = shallowRef<null | (() => Promise<void>)>(null)

const fields = computed(() => activeDatabase.value?.fields ?? [])
const loadedItemIds = computed(() => new Set(activeDatabase.value?.items.map(item => item.id) ?? []))
/** Records created here that the view's filters leave out; they show until you leave. */
const outsideView = computed(() => [...createdHere.value.values()].filter(item => !loadedItemIds.value.has(item.id)))
const visibleItems = computed(() => [...activeDatabase.value?.items ?? [], ...outsideView.value].map(rowEdits.display))
/** Marked only in filtered views; elsewhere a record missing from the page is on another page. */
const outsideViewIds = computed(() => new Set(activeView.value?.config.filters.length ? outsideView.value.map(item => item.id) : []))
const boardGroupFields = computed(() => activeDatabase.value?.fields.filter(field => field.type === 'select' || field.type === 'boolean' || field.type === 'person') ?? [])
const dateFields = computed(() => activeDatabase.value?.fields.filter(field => field.type === 'date') ?? [])
const boardField = computed(() => activeDatabase.value?.fields.find(field => field.id === activeView.value?.config.groupFieldId) ?? null)
watch([() => activeDatabaseSummary.value?.id, selectedViewId, debouncedSearch, calendarRange, () => JSON.stringify(activeView.value?.config)], () => { groupPages.value = {} })
function groupPage(key: string, delta: number) { groupPages.value = { ...groupPages.value, [key]: Math.max(1, (groupPages.value[key] ?? 1) + delta) } }
const boardGroups = computed(() => {
  const field = boardField.value
  if (!field) return []
  const counts = databaseQ.data.value?.groupCounts ?? {}
  if (field.type === 'boolean') {
    return [
      { key: 'false', label: 'Unchecked', total: counts.false ?? 0, items: visibleItems.value.filter(item => !item.values[field.id]) },
      { key: 'true', label: 'Checked', total: counts.true ?? 0, items: visibleItems.value.filter(item => Boolean(item.values[field.id])) },
    ]
  }
  if (field.type === 'person') {
    const memberIds = members.value.map(member => member.user.id)
    const extraIds = Object.keys(counts).filter(id => id && !memberIds.includes(id))
    const allIds = [...memberIds, ...extraIds]
    return [
      ...allIds.map(id => ({
        key: id,
        label: membersById.value[id]?.displayName ?? 'Member',
        total: counts[id] ?? 0,
        items: visibleItems.value.filter(item => {
          const v = item.values[field.id]
          return Array.isArray(v) && v[0] === id
        }),
      })),
      {
        key: '',
        label: 'Unassigned',
        total: counts[''] ?? 0,
        items: visibleItems.value.filter(item => {
          const v = item.values[field.id]
          return !Array.isArray(v) || !v.length
        }),
      },
    ]
  }
  return [...field.options.map(option => ({ key: option, label: option, total: counts[option] ?? 0, items: visibleItems.value.filter(item => item.values[field.id] === option) })), {
    key: '', label: 'No value', total: counts[''] ?? 0, items: visibleItems.value.filter(item => !item.values[field.id]),
  }]
})
const calendarDays = computed(() => {
  const start = new Date(`${calendarRange.value.from}T00:00:00`)
  return Array.from({ length: 42 }, (_, index) => {
    const date = new Date(start)
    date.setDate(start.getDate() + index)
    const key = localDateKey(date)
    const fieldId = activeView.value?.config.dateFieldId
    return { date, key, total: databaseQ.data.value?.groupCounts?.[key] ?? 0, current: date.getMonth() === calendarCursor.value.getMonth(), items: fieldId ? visibleItems.value.filter(item => item.values[fieldId] === key) : [] }
  })
})
const calendarTitle = computed(() => calendarCursor.value.toLocaleDateString(undefined, { month: 'long', year: 'numeric' }))
const canSaveView = computed(() => Boolean(
  viewName.value.trim()
  && viewFilters.value.every(filter => filterComplete(fields.value, filter))
  && viewSorts.value.every(sort => sort.fieldId)
  && (viewLayout.value !== 'board' || viewGroupFieldId.value)
  && (viewLayout.value !== 'calendar' || viewDateFieldId.value),
))

/**
 * Changes made from the toolbar save on their own, like Notion: a filter, a sort
 * or a hidden property applies as soon as it is complete. A concurrent change to
 * the view is reloaded once and this change applied on top of it.
 */
async function patchViewConfig(partial: Partial<DatabaseViewConfig>, retry = true): Promise<boolean> {
  const view = activeView.value
  if (!view) return false
  try {
    const { view: saved } = await api<{ view: DatabaseViewDTO }>(`/api/database-views/${view.id}`, {
      method: 'PATCH',
      body: { config: { ...view.config, columnWidths: { ...columnWidths.value }, ...partial }, version: view.version },
    })
    qc.setQueryData<DatabasePageDTO>(databaseKey.value, old => old
      ? { ...old, view: old.view.id === saved.id ? saved : old.view, views: old.views.map(candidate => candidate.id === saved.id ? saved : candidate) }
      : old)
    void qc.invalidateQueries({ queryKey: ['database', activeDatabaseSummary.value?.id] })
    return true
  }
  catch (error) {
    if (retry && isConflict(error)) {
      await databaseQ.refetch()
      return patchViewConfig(partial, false)
    }
    toast.add({ title: errorMessage(error), color: 'error' })
    return false
  }
}
const quickFilters = ref<EditableViewFilter[]>([])
const quickSorts = ref<DatabaseViewSort[]>([])
const quickFiltersOpen = ref(false)
const quickSortsOpen = ref(false)
const propertiesOpen = ref(false)
const activeFilters = computed(() => localFilters.value ?? activeView.value?.config.filters ?? [])
const activeSorts = computed(() => localSorts.value ?? activeView.value?.config.sorts ?? [])
const hasLocalViewOverrides = computed(() => localFilters.value !== null || localSorts.value !== null || localVisibleFieldIds.value !== null)
function resetLocalOverrides() {
  localFilters.value = null
  localSorts.value = null
  localVisibleFieldIds.value = null
}

watch(quickFiltersOpen, (open) => {
  if (open) quickFilters.value = editableFilters(activeFilters.value)
})
watch(quickSortsOpen, (open) => {
  if (open) quickSorts.value = activeSorts.value.map(sort => ({ ...sort }))
})
let quickTimer: ReturnType<typeof setTimeout> | undefined
function scheduleQuickSave(partial: () => Partial<DatabaseViewConfig>) {
  clearTimeout(quickTimer)
  quickTimer = setTimeout(() => {
    const next = partial()
    if (can(Permission.manageDatabases)) {
      void patchViewConfig(next)
    }
    else {
      if (next.filters !== undefined) localFilters.value = next.filters
      if (next.sorts !== undefined) localSorts.value = next.sorts
    }
  }, 400)
}
watch(quickFilters, () => {
  if (!quickFiltersOpen.value) return
  const complete = quickFilters.value.filter(filter => filterComplete(fields.value, filter))
  const next = complete.map(toViewFilter)
  if (JSON.stringify(next) === JSON.stringify(activeFilters.value)) return
  scheduleQuickSave(() => ({ filters: next }))
}, { deep: true })
watch(quickSorts, () => {
  if (!quickSortsOpen.value) return
  const next = quickSorts.value.map(sort => ({ ...sort }))
  if (JSON.stringify(next) === JSON.stringify(activeSorts.value)) return
  scheduleQuickSave(() => ({ sorts: next }))
}, { deep: true })
function editableFilters(filters: DatabaseViewFilter[]): EditableViewFilter[] {
  return filters.map(filter => ({ fieldId: filter.fieldId, operator: filter.operator, value: filter.value === undefined || filter.value === null ? '' : String(filter.value) }))
}
function toViewFilter(filter: EditableViewFilter): DatabaseViewFilter {
  return { fieldId: filter.fieldId, operator: filter.operator, ...(filterNeedsValue(filter) ? { value: filterValueFor(fields.value, filter) } : {}) }
}
function setFieldVisible(fieldId: string, visible: boolean) {
  const current = localVisibleFieldIds.value ?? activeView.value?.config.visibleFieldIds ?? fields.value.map(field => field.id)
  const next = visible ? [...new Set([...current, fieldId])] : current.filter(id => id !== fieldId)
  const normalized = next.length === fields.value.length ? null : next
  if (can(Permission.manageDatabases)) void patchViewConfig({ visibleFieldIds: normalized })
  else localVisibleFieldIds.value = normalized
}

/** The record open as a page: from the loaded page when it is there, otherwise on its own. */
const recordQ = useQuery({
  queryKey: computed(() => ['database-item', selectedRecordId.value] as const),
  queryFn: () => api<{ item: DatabaseItemDTO & { linked: Record<string, LinkedRecordDTO> } }>(`/api/items/${selectedRecordId.value}`),
  enabled: computed(() => Boolean(selectedRecordId.value) && !visibleItems.value.some(item => item.id === selectedRecordId.value)),
})
watch(() => recordQ.data.value?.item.linked, records => { if (records) rememberLinked(Object.values(records)) })
const panelItem = computed(() => {
  const id = selectedRecordId.value
  if (!id) return null
  return visibleItems.value.find(item => item.id === id) ?? (recordQ.data.value?.item.id === id ? rowEdits.display(recordQ.data.value.item) : null)
})
const panelOpen = computed({
  get: () => Boolean(selectedRecordId.value),
  set: (open) => { if (!open) selectedRecordId.value = null },
})
function openRecord(item: DatabaseItemDTO) {
  selectedRecordId.value = item.id
}
function updateRecord(item: DatabaseItemDTO, patch: { title?: string; values?: Record<string, DatabaseValue> }) {
  rowEdits.update(item, patch)
}
const draggedItemId = ref<string | null>(null)

watch([databases, selectedDatabaseId], ([list, id]) => {
  if (!id || !list.length || list.some(database => database.id === id)) return
  selectedDatabaseId.value = list[0]?.id ?? null
}, { immediate: true })

watch([activeDatabaseSummary, selectedViewId], ([database, viewId]) => {
  const first = database?.views[0]
  if (database && first && (!viewId || !database.views.some(view => view.id === viewId))) {
    // A link to one record arrives without a view; keep the record while the first view is added.
    void navigateTo(databasePath(database.id, showArchived.value, first.id, selectedRecordId.value), { replace: true })
  }
}, { immediate: true })
watch([selectedDatabaseId, selectedViewId, debouncedSearch], () => { page.value = 1 })

watch(() => nav.createDatabaseOpen.value, (open) => {
  if (!open) return
  nav.createDatabaseOpen.value = false
  openCreateDatabase()
})

function inputValue(event: Event): string {
  return (event.target as HTMLInputElement).value
}

async function refresh() {
  await Promise.all([qc.invalidateQueries({ queryKey: ['database'] }), qc.invalidateQueries({ queryKey: ['data-resources'] })])
}

/** Runs a change and refreshes in the background, so its dialog can close as soon as it is saved. */
async function mutate(action: () => Promise<unknown>, success?: string) {
  if (saving.value) return false
  saving.value = true
  try {
    await action()
    if (success) toast.add({ title: success, color: 'success' })
    void refresh()
    return true
  }
  catch (error) {
    toast.add({ title: errorMessage(error), color: 'error' })
    return false
  }
  finally {
    saving.value = false
  }
}

function openCreateDatabase() {
  siblingStoreId.value = undefined
  editingDatabaseId.value = null
  databaseName.value = ''
  databaseTemplate.value = 'empty'
  showDatabaseForm.value = true
}

function openRenameDatabase() {
  const database = activeDatabase.value
  if (!database) return
  editingDatabaseId.value = database.id
  databaseName.value = database.name
  showDatabaseForm.value = true
}

async function saveDatabase() {
  const name = databaseName.value.trim()
  if (!name || !serverId.value) return
  const editing = editingDatabaseId.value
  let createdId: string | null = null
  const ok = await mutate(async () => {
    if (editing) await api(`/api/databases/${editing}`, { method: 'PATCH', body: { name } })
    else {
      const result = await api<{ database: DatabaseDTO }>(`/api/servers/${serverId.value}/databases`, { method: 'POST', body: { name, storeId: siblingStoreId.value, fields: dataTemplateFields(databaseTemplate.value) } })
      createdId = result.database.id
    }
  }, editing ? 'Table renamed' : siblingStoreId.value ? 'Table created' : 'Database created')
  if (!ok) return
  showDatabaseForm.value = false
  // Open the new database once the list knows it; an unknown id falls back to the first database.
  if (createdId) {
    await refresh()
    await navigateTo(databasePath(createdId))
  }
}

async function archiveDatabase() {
  const database = activeDatabase.value
  if (!database) return
  await mutate(() => api(`/api/databases/${database.id}`, { method: 'PATCH', body: { archived: !database.archivedAt } }), database.archivedAt ? 'Database restored' : 'Database archived')
}

function deleteDatabase() {
  const database = activeDatabase.value
  if (!database) return
  askConfirm(`Move to Trash: ${database.name}?`, async () => {
    await mutate(() => api(`/api/databases/${database.id}`, { method: 'DELETE' }), 'Database moved to Trash')
  })
}

function openCreateField() {
  if (!activeDatabase.value) return
  editingFieldId.value = null
  fieldName.value = ''
  fieldType.value = 'text'
  fieldOptions.value = ''
  fieldOptionColors.value = {}
  fieldRelationDatabaseId.value = activeDatabase.value.id
  showFieldForm.value = true
}

function openEditField(field: DatabaseFieldDTO) {
  editingFieldId.value = field.id
  fieldName.value = field.name
  fieldType.value = field.type
  fieldOptions.value = field.options.join(', ')
  fieldOptionColors.value = { ...field.optionColors }
  fieldRelationDatabaseId.value = field.relation?.databaseId ?? ''
  showFieldForm.value = true
}

/** What a new field sends: its options and colors for a select, its target for a relation. */
function fieldBody(name: string) {
  const options = fieldOptions.value.split(',').map(option => option.trim()).filter(Boolean)
  const optionColors = hasFieldOptions(fieldType.value)
    ? Object.fromEntries(options.flatMap(opt => fieldOptionColors.value[opt] ? [[opt, fieldOptionColors.value[opt]]] : []))
    : undefined
  return {
    name,
    type: fieldType.value,
    options: hasFieldOptions(fieldType.value) ? options : [],
    ...(optionColors && Object.keys(optionColors).length ? { optionColors } : {}),
    ...(fieldType.value === 'relation' ? { relation: { databaseId: fieldRelationDatabaseId.value } } : {}),
  }
}
const fieldFormComplete = computed(() => Boolean(fieldName.value.trim()) && (fieldType.value !== 'relation' || Boolean(fieldRelationDatabaseId.value)))

async function saveField() {
  const database = activeDatabase.value
  const name = fieldName.value.trim()
  if (!database || !name) return
  const editing = editingFieldId.value
  const body = editing
    ? { name, ...(hasFieldOptions(fieldType.value) ? { options: fieldBody(name).options, optionColors: fieldOptionColors.value } : {}) }
    : fieldBody(name)
  const ok = await mutate(
    () => editing
      ? api(`/api/database-fields/${editing}`, { method: 'PATCH', body })
      : api(`/api/databases/${database.id}/fields`, { method: 'POST', body }),
    editing ? 'Field updated' : 'Field created',
  )
  if (ok) showFieldForm.value = false
}

/** Creates a new Select / Multi-select option directly from a cell popover and selects it on that row. */
async function handleCreateOption(row: TableRow | DatabaseItemDTO, payload: { field: DatabaseFieldDTO; option: string }) {
  const { field, option } = payload
  const nextOptions = [...field.options, option]
  const ok = await mutate(() => api(`/api/database-fields/${field.id}`, { method: 'PATCH', body: { options: nextOptions } }))
  if (!ok) return
  if ('kind' in row) {
    const current = row.values[field.id]
    const nextVal = field.type === 'multi_select' ? [...(Array.isArray(current) ? current : []), option] : option
    updateTableValue(row, field, nextVal)
  }
  else {
    const current = row.values[field.id]
    const nextVal = field.type === 'multi_select' ? [...(Array.isArray(current) ? current : []), option] : option
    void updateFieldValue(row, field, nextVal)
  }
}

function deleteField(field: DatabaseFieldDTO) {
  askConfirm(`Move to Trash: ${field.name}?`, async () => {
    await mutate(() => api(`/api/database-fields/${field.id}`, { method: 'DELETE' }), 'Field moved to Trash')
  })
}

async function moveField(field: DatabaseFieldDTO, direction: -1 | 1) {
  const fields = activeDatabase.value?.fields ?? []
  const index = fields.findIndex(candidate => candidate.id === field.id)
  const other = fields[index + direction]
  if (!other) return
  await mutate(() => Promise.all([
    api(`/api/database-fields/${field.id}`, { method: 'PATCH', body: { position: other.position } }),
    api(`/api/database-fields/${other.id}`, { method: 'PATCH', body: { position: field.position } }),
  ]))
}

function openCreateView() {
  const fields = activeDatabase.value?.fields ?? []
  editingViewId.value = null
  viewName.value = ''
  viewLayout.value = 'table'
  viewVisibleFieldIds.value = fields.map(field => field.id)
  viewSorts.value = [{ fieldId: 'title', direction: 'asc' }]
  viewFilters.value = []
  viewGroupFieldId.value = boardGroupFields.value[0]?.id ?? ''
  viewDateFieldId.value = dateFields.value[0]?.id ?? ''
  viewCardCover.value = 'auto'
  showViewForm.value = true
}

function openEditView(view: DatabaseViewDTO) {
  const fields = activeDatabase.value?.fields ?? []
  editingViewId.value = view.id
  viewName.value = view.name
  viewLayout.value = view.layout
  viewVisibleFieldIds.value = view.config.visibleFieldIds === null ? fields.map(field => field.id) : [...view.config.visibleFieldIds]
  viewSorts.value = view.config.sorts.map(sort => ({ ...sort }))
  viewFilters.value = editableFilters(view.config.filters)
  viewGroupFieldId.value = view.config.groupFieldId ?? ''
  viewDateFieldId.value = view.config.dateFieldId ?? ''
  viewCardCover.value = view.config.cardCover ?? 'auto'
  showViewForm.value = true
}

async function saveView() {
  const database = activeDatabase.value
  const name = viewName.value.trim()
  if (!database || !name) return
  const current = editingViewId.value ? views.value.find(view => view.id === editingViewId.value) : null
  const allFieldIds = database.fields.map(field => field.id)
  const config = defaultDatabaseViewConfig()
  config.visibleFieldIds = viewVisibleFieldIds.value.length === allFieldIds.length ? null : [...viewVisibleFieldIds.value]
  config.sorts = viewSorts.value.map(sort => ({ ...sort }))
  config.filters = viewFilters.value.map(toViewFilter)
  config.groupFieldId = viewLayout.value === 'board' ? viewGroupFieldId.value || null : null
  config.dateFieldId = viewLayout.value === 'calendar' ? viewDateFieldId.value || null : null
  config.columnWidths = { ...current?.config.columnWidths }
  config.columnSummaries = { ...current?.config.columnSummaries }
  config.cardCover = viewCardCover.value || 'auto'
  let createdId: string | null = null
  const ok = await mutate(async () => {
    if (current) {
      await api(`/api/database-views/${current.id}`, { method: 'PATCH', body: { name, layout: viewLayout.value, config, version: current.version } })
    }
    else {
      const result = await api<{ view: DatabaseViewDTO }>(`/api/databases/${database.id}/views`, { method: 'POST', body: { name, layout: viewLayout.value, config } })
      createdId = result.view.id
    }
  }, current ? 'View updated' : 'View created')
  if (!ok) return
  showViewForm.value = false
  if (createdId) await navigateTo(databasePath(database.id, false, createdId))
}

function deleteView(view: DatabaseViewDTO) {
  askConfirm(`Move to Trash: ${view.name}?`, async () => {
    const removed = await mutate(() => api(`/api/database-views/${view.id}`, { method: 'DELETE' }), 'View moved to Trash')
    if (removed) {
      const next = views.value.find(candidate => candidate.id !== view.id)
      await navigateTo(databasePath(view.databaseId, false, next?.id), { replace: true })
    }
  })
}

function toggleVisibleField(fieldId: string, visible: boolean) {
  viewVisibleFieldIds.value = visible
    ? [...new Set([...viewVisibleFieldIds.value, fieldId])]
    : viewVisibleFieldIds.value.filter(id => id !== fieldId)
}

function changeCalendarMonth(direction: -1 | 1) {
  calendarCursor.value = new Date(calendarCursor.value.getFullYear(), calendarCursor.value.getMonth() + direction, 1)
  page.value = 1
}

function goCalendarToday() {
  const now = new Date()
  calendarCursor.value = new Date(now.getFullYear(), now.getMonth(), 1)
  page.value = 1
}

function boardValueForGroup(field: DatabaseFieldDTO, groupKey: string): DatabaseValue {
  if (field.type === 'boolean') return groupKey === 'true'
  if (field.type === 'person') return groupKey ? [groupKey] : []
  return groupKey || null
}

function boardGroupInitialValues(field: DatabaseFieldDTO, groupKey: string): Record<string, DatabaseValue> {
  if (field.type === 'boolean') return { [field.id]: groupKey === 'true' }
  if (field.type === 'person') return groupKey ? { [field.id]: [groupKey] } : {}
  return groupKey ? { [field.id]: groupKey } : {}
}

function dropBoard(group: string) {
  if (!can(Permission.writeData)) return
  const item = visibleItems.value.find(candidate => candidate.id === draggedItemId.value)
  const field = boardField.value
  draggedItemId.value = null
  if (item && field) void updateFieldValue(item, field, boardValueForGroup(field, group))
}

function dropCalendarDay(dateKey: string) {
  if (!can(Permission.writeData)) return
  const item = visibleItems.value.find(candidate => candidate.id === draggedItemId.value)
  const dateField = fields.value.find(f => f.id === activeView.value?.config.dateFieldId)
  draggedItemId.value = null
  if (item && dateField) void updateFieldValue(item, dateField, dateKey)
}

async function addItemInGroup(values: Record<string, DatabaseValue>) {
  const database = activeDatabase.value
  if (!database || showArchived.value || !can(Permission.writeData)) return
  await newRecords.submit(database.id, 'Untitled', { ...filterDefaults(), ...values })
}

/** Updates an option's color right from any cell dropdown popover. */
async function handleUpdateOptionColor(payload: { field: DatabaseFieldDTO; option: string; color: DatabaseOptionColor }) {
  const { field, option, color } = payload
  const nextColors: Record<string, DatabaseOptionColor> = { ...field.optionColors, [option]: color }
  await mutate(() => api(`/api/database-fields/${field.id}`, { method: 'PATCH', body: { optionColors: nextColors } }))
}

/** 1-click sort from column header or sort pill. Works for all readers (local or saved). */
function applySortRule(fieldId: string, direction: 'asc' | 'desc') {
  const next: DatabaseViewSort[] = [{ fieldId, direction }, ...activeSorts.value.filter(s => s.fieldId !== fieldId)].slice(0, 3)
  if (can(Permission.manageDatabases)) void patchViewConfig({ sorts: next })
  else localSorts.value = next
}

function flipSort(fieldId: string) {
  const existing = activeSorts.value.find(s => s.fieldId === fieldId)
  if (!existing) return
  const next = activeSorts.value.map(s => s.fieldId === fieldId ? { ...s, direction: s.direction === 'asc' ? 'desc' as const : 'asc' as const } : s)
  if (can(Permission.manageDatabases)) void patchViewConfig({ sorts: next })
  else localSorts.value = next
}

function removeSort(fieldId: string) {
  const next = activeSorts.value.filter(s => s.fieldId !== fieldId)
  if (can(Permission.manageDatabases)) void patchViewConfig({ sorts: next })
  else localSorts.value = next
}

function removeFilterAt(index: number) {
  const next = activeFilters.value.filter((_, i) => i !== index)
  if (can(Permission.manageDatabases)) void patchViewConfig({ filters: next })
  else localFilters.value = next
}

function filterByColumn(fieldId: string) {
  const field = fields.value.find(f => f.id === fieldId)
  const defaultOp = field?.type === 'relation' || field?.type === 'media'
    ? 'is_not_empty'
    : field?.type === 'select' || field?.type === 'boolean' || field?.type === 'date' || field?.type === 'number'
      ? 'equals'
      : 'contains'
  quickFilters.value = [...editableFilters(activeFilters.value), { fieldId, operator: defaultOp, value: '' }]
  quickFiltersOpen.value = true
}

function sortDirectionFor(fieldId: string): 'asc' | 'desc' | null {
  return activeSorts.value.find(s => s.fieldId === fieldId)?.direction ?? null
}

function fieldDisplayName(fieldId: string): string {
  if (fieldId === 'title') return 'Title'
  if (fieldId === 'updatedAt') return 'Last edited'
  if (fieldId === 'createdAt') return 'Created time'
  return fields.value.find(f => f.id === fieldId)?.name ?? 'Field'
}

function filterPillLabel(filter: DatabaseViewFilter): string {
  const name = fieldDisplayName(filter.fieldId)
  const op = filter.operator.replaceAll('_', ' ')
  if (!filterNeedsValue(filter)) return `${name} ${op}`
  if (fields.value.find(f => f.id === filter.fieldId)?.type === 'person' && typeof filter.value === 'string') {
    return `${name} ${op} ${membersById.value[filter.value]?.displayName ?? 'Member'}`
  }
  return `${name} ${op} ${String(filter.value ?? '')}`
}

/** 1-click view layout switch & duplicate view from view tab menu. */
async function switchViewLayout(layout: DatabaseViewLayout) {
  const view = activeView.value
  const database = activeDatabase.value
  if (!view || !database || view.layout === layout) return
  if (layout === 'board' && !boardGroupFields.value.length) {
    toast.add({ title: 'Add a Select, Checkbox, or Person field first to use Board layout', color: 'warning' })
    return
  }
  if (layout === 'calendar' && !dateFields.value.length) {
    toast.add({ title: 'Add a Date field first to use Calendar layout', color: 'warning' })
    return
  }
  const config: DatabaseViewConfig = {
    ...view.config,
    groupFieldId: layout === 'board' ? (view.config.groupFieldId || boardGroupFields.value[0]?.id || null) : view.config.groupFieldId,
    dateFieldId: layout === 'calendar' ? (view.config.dateFieldId || dateFields.value[0]?.id || null) : view.config.dateFieldId,
  }
  await mutate(() => api(`/api/database-views/${view.id}`, {
    method: 'PATCH',
    body: { name: view.name, layout, config, version: view.version },
  }))
}

async function duplicateActiveView() {
  const view = activeView.value
  const database = activeDatabase.value
  if (!view || !database) return
  let createdId: string | null = null
  const ok = await mutate(async () => {
    const result = await api<{ view: DatabaseViewDTO }>(`/api/databases/${database.id}/views`, {
      method: 'POST',
      body: { name: `${view.name} copy`, layout: view.layout, config: view.config },
    })
    createdId = result.view.id
  }, 'View duplicated')
  if (ok && createdId) await navigateTo(databasePath(database.id, false, createdId))
}

/** Row drag-and-drop manual reordering & bulk selection in Table view. */
const draggedRowId = ref<string | null>(null)
const dragOverRowId = ref<string | null>(null)
function onRowDragOver(row: TableRow) {
  if (row.kind === 'saved' && draggedRowId.value && draggedRowId.value !== row.item.id) dragOverRowId.value = row.item.id
}
function onRowDragLeave(row: TableRow) {
  if (row.kind === 'saved' && dragOverRowId.value === row.item.id) dragOverRowId.value = null
}
function onRowDrop(row: TableRow) {
  if (row.kind === 'saved') void dropTableRow(row.item)
}
const selectedRowIds = ref<Set<string>>(new Set())
watch([() => activeDatabaseSummary.value?.id, selectedViewId], () => { selectedRowIds.value = new Set() })

function toggleRowSelected(id: string) {
  const next = new Set(selectedRowIds.value)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  selectedRowIds.value = next
}
const allVisibleSelected = computed(() => visibleItems.value.length > 0 && visibleItems.value.every(i => selectedRowIds.value.has(i.id)))
function toggleSelectAllRows() {
  if (allVisibleSelected.value) selectedRowIds.value = new Set()
  else selectedRowIds.value = new Set(visibleItems.value.map(i => i.id))
}

async function dropTableRow(targetItem: DatabaseItemDTO) {
  const sourceId = draggedRowId.value
  draggedRowId.value = null
  dragOverRowId.value = null
  if (!sourceId || sourceId === targetItem.id || !can(Permission.writeData)) return
  const list = [...visibleItems.value]
  const from = list.findIndex(item => item.id === sourceId)
  const to = list.findIndex(item => item.id === targetItem.id)
  if (from < 0 || to < 0) return
  const [moved] = list.splice(from, 1)
  list.splice(to, 0, moved!)
  // Clear active sorts so manual drag order takes effect immediately, like Notion.
  if (activeSorts.value.length) {
    if (can(Permission.manageDatabases)) await patchViewConfig({ sorts: [] })
    else localSorts.value = []
  }
  await mutate(() => Promise.all(list.map((item, idx) => {
    const nextPos = (idx + 1) * 1024
    if (item.position === nextPos) return Promise.resolve()
    return api(`/api/items/${item.id}/properties`, { method: 'PATCH', body: { position: nextPos, version: item.version } })
  })))
}

async function bulkDuplicateSelected() {
  const items = visibleItems.value.filter(i => selectedRowIds.value.has(i.id))
  for (const item of items) await duplicateItem(item)
  selectedRowIds.value = new Set()
}

function bulkDeleteSelected() {
  const ids = [...selectedRowIds.value]
  if (!ids.length) return
  askConfirm(`Move ${ids.length} ${ids.length === 1 ? 'record' : 'records'} to Trash?`, async () => {
    await mutate(() => Promise.all(ids.map(id => api(`/api/items/${id}`, { method: 'DELETE' }))), `${ids.length} moved to Trash`)
    selectedRowIds.value = new Set()
  })
}

const DEFAULT_FIELD_NAMES: Record<DatabaseFieldType, string> = {
  text: 'Notes', number: 'Amount', boolean: 'Done', date: 'Date',
  select: 'Status', multi_select: 'Tags', url: 'Website', email: 'Email',
  phone: 'Phone', person: 'Owner', relation: 'Related', media: 'Files & Media',
}
const autoFilledFieldName = ref(false)
function selectQuickFieldType(type: DatabaseFieldType) {
  fieldType.value = type
  if (!fieldName.value.trim() || autoFilledFieldName.value) {
    fieldName.value = DEFAULT_FIELD_NAMES[type]
    autoFilledFieldName.value = true
  }
}

/** Drag-and-drop column reordering in Table view and Properties popover. */
const draggedFieldId = ref<string | null>(null)
const dragOverFieldId = ref<string | null>(null)
function onFieldDragStart(fieldId: string) {
  if (can(Permission.manageDatabases)) draggedFieldId.value = fieldId
}
function onFieldDragOver(fieldId: string) {
  if (can(Permission.manageDatabases) && draggedFieldId.value && draggedFieldId.value !== fieldId) dragOverFieldId.value = fieldId
}
function onFieldDragLeave(fieldId: string) {
  if (dragOverFieldId.value === fieldId) dragOverFieldId.value = null
}
async function dropFieldColumn(targetField: DatabaseFieldDTO) {
  const sourceId = draggedFieldId.value
  draggedFieldId.value = null
  dragOverFieldId.value = null
  if (!sourceId || sourceId === targetField.id || !can(Permission.manageDatabases)) return
  const list = [...fields.value]
  const from = list.findIndex(f => f.id === sourceId)
  const to = list.findIndex(f => f.id === targetField.id)
  if (from < 0 || to < 0) return
  const [moved] = list.splice(from, 1)
  list.splice(to, 0, moved!)
  await mutate(() => Promise.all(list.map((field, index) => api(`/api/database-fields/${field.id}`, { method: 'PATCH', body: { position: (index + 1) * 1024 } }))))
}

/** Column footer summary calculation (no formula language). */
const localSummaries = ref<Record<string, DatabaseColumnSummary>>({})
function summaryModeFor(columnKey: string): DatabaseColumnSummary {
  return localSummaries.value[columnKey] ?? activeView.value?.config.columnSummaries?.[columnKey] ?? (columnKey === 'title' ? 'count' : 'none')
}
function setColumnSummary(columnKey: string, mode: DatabaseColumnSummary) {
  localSummaries.value = { ...localSummaries.value, [columnKey]: mode }
  if (can(Permission.manageDatabases)) {
    const merged = { ...activeView.value?.config.columnSummaries, ...localSummaries.value }
    const next = Object.fromEntries(Object.entries(merged).filter(([k, v]) => !(k === columnKey && mode === 'none') && v !== 'none')) as Record<string, DatabaseColumnSummary>
    void patchViewConfig({ columnSummaries: next })
  }
}
function summaryMenuFor(columnKey: string, field?: DatabaseFieldDTO) {
  const modes: DatabaseColumnSummary[] = field?.type === 'number'
    ? ['none', 'count', 'filled', 'empty', 'sum', 'avg']
    : ['none', 'count', 'filled', 'empty']
  const labels: Record<DatabaseColumnSummary, string> = {
    none: 'None', count: 'Count all', filled: 'Count filled', empty: 'Count empty', sum: 'Sum', avg: 'Average',
  }
  return [modes.map(mode => ({ label: labels[mode], onSelect: () => setColumnSummary(columnKey, mode) }))]
}
function summaryTextFor(columnKey: string, field?: DatabaseFieldDTO): string {
  const mode = summaryModeFor(columnKey)
  if (mode === 'none') return ''
  const items = visibleItems.value
  if (mode === 'count') return `${items.length}`
  const isEmpty = (val: unknown) => val === null || val === undefined || val === '' || (Array.isArray(val) && !val.length) || val === false
  if (mode === 'filled') {
    const n = columnKey === 'title' ? items.filter(i => i.title.trim()).length : items.filter(i => !isEmpty(i.values[columnKey])).length
    return `${n} filled`
  }
  if (mode === 'empty') {
    const n = columnKey === 'title' ? items.filter(i => !i.title.trim()).length : items.filter(i => isEmpty(i.values[columnKey])).length
    return `${n} empty`
  }
  if (field?.type === 'number') {
    const nums = items.map(i => i.values[columnKey]).filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
    if (!nums.length) return '0'
    const sum = nums.reduce((acc, n) => acc + n, 0)
    if (mode === 'sum') return `Σ ${Number(sum.toFixed(2))}`
    if (mode === 'avg') return `Avg ${Number((sum / nums.length).toFixed(2))}`
  }
  return ''
}

const cardCoverChoices = computed(() => [
  { label: 'Auto (Media field or Page cover)', value: 'auto' },
  { label: 'Page cover only', value: 'page_cover' },
  { label: 'No cover', value: 'none' },
  ...fields.value.filter(f => f.type === 'media').map(f => ({ label: `Field: ${f.name}`, value: f.id })),
])

async function duplicateItem(item: DatabaseItemDTO) {
  const database = activeDatabase.value
  if (!database || showArchived.value || !can(Permission.writeData)) return
  await newRecords.submit(database.id, `${item.title} (copy)`, { ...item.values })
}

async function copyRecordLink(item: DatabaseItemDTO) {
  try {
    await navigator.clipboard.writeText(`${window.location.origin}${itemPath(item.id)}`)
    toast.add({ title: 'Link copied', color: 'success' })
  }
  catch {
    toast.add({ title: 'Could not copy link', color: 'error' })
  }
}

function focusNewRecord() {
  void nextTick(() => {
    const input = document.querySelector<HTMLInputElement>('[data-new-record] input')
    input?.scrollIntoView({ block: 'nearest' })
    input?.focus()
  })
}

/**
 * Values that make a new record match the view's filters where one value clearly
 * does, like Notion: "Status is Done" starts the record as Done. Title filters and
 * ranges are left alone; those records still stay visible until you leave the view.
 */
function filterDefaults(): Record<string, DatabaseValue> {
  const values: Record<string, DatabaseValue> = {}
  const fields = new Map(activeDatabase.value?.fields.map(field => [field.id, field]) ?? [])
  for (const filter of activeView.value?.config.filters ?? []) {
    const field = fields.get(filter.fieldId)
    if (!field || filter.value === undefined || filter.value === null || filter.fieldId in values) continue
    if (filter.operator === 'equals' || (filter.operator === 'contains' && field.type === 'text')) values[field.id] = filter.value
  }
  return values
}

// A picker or focused input stays mounted as its row changes from blank to saving to saved.
const createdRowKeys = new Map<string, number>()
const newRecords = useNewRecords(
  async (databaseId, title, values, requestId) => (await api<{ item: DatabaseItemDTO }>(`/api/databases/${databaseId}/items`, { method: 'POST', body: { title, values, requestId } })).item,
  {
    onCreated(databaseId, item, rowKey, patch) {
      createdRowKeys.set(item.id, rowKey)
      if (patch.title !== undefined || patch.values) rowEdits.update(item, patch)
      void qc.invalidateQueries({ queryKey: ['data-resources'] })
      const key = databaseKey.value
      if (key[1] !== databaseId) return
      createdHere.value = new Map(createdHere.value).set(item.id, item)
      const page = qc.getQueryData<DatabasePageDTO>(key)
      // The view changed or is loading while the record saved; that load may predate it.
      if (!page || databaseQ.isFetching.value) {
        void qc.invalidateQueries({ queryKey: ['database', databaseId] })
        return
      }
      if (!page.items.some(existing => existing.id === item.id)) qc.setQueryData<DatabasePageDTO>(key, { ...page, items: [...page.items, item], total: page.total + 1 })
    },
    // Once a burst of typed records has saved, reload the view so the ones its
    // filters leave out are marked; they stay on screen through createdHere.
    onIdle() {
      if (activeView.value?.config.filters.length) void databaseQ.refetch()
    },
  },
)
const pendingRecords = computed(() => newRecords.pending.value.filter(record => record.databaseId === activeDatabase.value?.id))

type TableRow = { key: string; title: string; values: Record<string, DatabaseValue> } & (
  | { kind: 'saved'; item: DatabaseItemDTO }
  | { kind: 'pending'; record: (typeof newRecords.pending.value)[number] }
  | { kind: 'draft' }
)
const tableRows = computed(() => {
  const rows: TableRow[] = visibleItems.value.map(item => ({
    kind: 'saved', item, title: item.title, values: item.values,
    key: createdRowKeys.has(item.id) ? `new:${createdRowKeys.get(item.id)}` : item.id,
  }))
  for (const record of pendingRecords.value) {
    rows.push({ kind: 'pending', record, title: record.title, values: record.values, key: `new:${record.key}` })
  }
  if (!showArchived.value && !search.value && can(Permission.writeData)) {
    rows.push({ kind: 'draft', title: '', values: {}, key: `new:${newRecords.nextKey.value}` })
  }
  return rows
})

function submitNewRecord(title: string, values: Record<string, DatabaseValue> = {}) {
  const database = activeDatabase.value
  if (database) void newRecords.submit(database.id, title, { ...filterDefaults(), ...values })
}

function updateTableTitle(row: TableRow, event: Event) {
  const title = inputValue(event).trim()
  if (!title || title === row.title) return
  if (row.kind === 'saved') void updateTitle(row.item, event)
  else if (row.kind === 'pending') newRecords.update(row.record, { title })
  else submitNewRecord(title)
}

function enterTableTitle(row: TableRow, event: KeyboardEvent) {
  if (row.kind !== 'draft' || event.isComposing) return
  event.preventDefault()
  if (!inputValue(event).trim()) return
  updateTableTitle(row, event)
  focusNewRecord()
}

const draftCreatedForMedia = ref<Map<string, DatabaseItemDTO>>(new Map())

async function ensureDraftItemForMedia(rowKey: string): Promise<string | null> {
  const existing = draftCreatedForMedia.value.get(rowKey)
  if (existing) return existing.id
  const database = activeDatabase.value
  if (!database || showArchived.value || !can(Permission.writeData)) return null
  try {
    const { item } = await api<{ item: DatabaseItemDTO }>(`/api/databases/${database.id}/items`, {
      method: 'POST',
      body: { title: 'Untitled', values: filterDefaults() },
    })
    draftCreatedForMedia.value = new Map(draftCreatedForMedia.value).set(rowKey, item)
    createdHere.value = new Map(createdHere.value).set(item.id, item)
    const key = databaseKey.value
    const pageData = qc.getQueryData<DatabasePageDTO>(key)
    if (pageData && !pageData.items.some(existingItem => existingItem.id === item.id)) {
      qc.setQueryData<DatabasePageDTO>(key, { ...pageData, items: [...pageData.items, item], total: pageData.total + 1 })
    }
    void qc.invalidateQueries({ queryKey: ['data-resources'] })
    return item.id
  }
  catch (error) {
    toast.add({ title: errorMessage(error), color: 'error' })
    return null
  }
}

function updateTableValue(row: TableRow, field: DatabaseFieldDTO, value: DatabaseValue) {
  const values = { [field.id]: value }
  if (row.kind === 'saved') void updateFieldValue(row.item, field, value)
  else if (row.kind === 'pending') newRecords.update(row.record, { values })
  else {
    const created = draftCreatedForMedia.value.get(row.key)
    if (created) {
      const next = new Map(draftCreatedForMedia.value)
      next.delete(row.key)
      draftCreatedForMedia.value = next
      void updateFieldValue(created, field, value)
      return
    }
    if (value !== null && value !== '' && (!Array.isArray(value) || value.length)) submitNewRecord('Untitled', values)
  }
}

/** + Record: in a table, go to the New record row; elsewhere add an "Untitled" record. */
async function addItem() {
  if (activeView.value?.layout === 'table') {
    focusNewRecord()
    return
  }
  const database = activeDatabase.value
  if (database) await newRecords.submit(database.id, 'Untitled', filterDefaults())
}

async function updateTitle(item: DatabaseItemDTO, event: Event) {
  const title = inputValue(event).trim()
  if (!title || title === item.title) return
  rowEdits.update(item, { title })
}

async function updateFieldValue(item: DatabaseItemDTO, field: DatabaseFieldDTO, value: DatabaseValue) {
  if (JSON.stringify(item.values[field.id] ?? null) === JSON.stringify(value ?? null)) return
  rowEdits.update(item, { values: { [field.id]: value } })
}

function deleteItem(item: DatabaseItemDTO) {
  askConfirm(`Move to Trash: ${item.title}?`, async () => {
    const removed = await mutate(() => api(`/api/items/${item.id}`, { method: 'DELETE' }))
    if (!removed) return
    if (selectedRecordId.value === item.id) selectedRecordId.value = null
    rowEdits.discard(item)
    if (createdHere.value.has(item.id)) {
      const next = new Map(createdHere.value)
      next.delete(item.id)
      createdHere.value = next
    }
    qc.setQueryData<DatabasePageDTO>(databaseKey.value, old => old
      ? { ...old, items: old.items.filter(candidate => candidate.id !== item.id), total: Math.max(0, old.total - 1) }
      : old)
  })
}

function askConfirm(title: string, action: () => Promise<void>) {
  confirmTitle.value = title
  confirmAction.value = action
  showConfirm.value = true
}

async function confirmMutation() {
  if (!confirmAction.value) return
  await confirmAction.value()
  showConfirm.value = false
  confirmAction.value = null
}

/** + in the table header: name, pick a type, and it is there. */
const newFieldOpen = ref(false)
watch(newFieldOpen, (open) => {
  if (!open) return
  editingFieldId.value = null
  fieldName.value = ''
  autoFilledFieldName.value = false
  fieldType.value = 'text'
  fieldOptions.value = ''
  fieldOptionColors.value = {}
  fieldRelationDatabaseId.value = activeDatabase.value?.id ?? ''
})
async function createFieldQuick() {
  const database = activeDatabase.value
  const name = fieldName.value.trim()
  if (!database || !name || !fieldFormComplete.value) return
  const ok = await mutate(() => api(`/api/databases/${database.id}/fields`, { method: 'POST', body: fieldBody(name) }), 'Field added')
  if (ok) newFieldOpen.value = false
}

function rowMenu(item: DatabaseItemDTO) {
  return [[
    { label: 'Open full page', icon: 'i-ph-arrow-square-out', onSelect: () => void navigateTo(itemPath(item.id)) },
    ...(can(Permission.writeData) ? [{ label: 'Duplicate', icon: 'i-ph-copy', onSelect: () => void duplicateItem(item) }] : []),
    { label: 'Copy link', icon: 'i-ph-link', onSelect: () => void copyRecordLink(item) },
  ], ...(can(Permission.manageDatabases) ? [[
    { label: 'Move to Trash', icon: 'i-ph-trash', color: 'error' as const, onSelect: () => deleteItem(item) },
  ]] : [])]
}

function titleHeaderMenu() {
  return [[
    { label: 'Sort A → Z', icon: 'i-ph-sort-ascending', onSelect: () => applySortRule('title', 'asc') },
    { label: 'Sort Z → A', icon: 'i-ph-sort-descending', onSelect: () => applySortRule('title', 'desc') },
    { label: 'Filter by Title', icon: 'i-ph-funnel-simple', onSelect: () => filterByColumn('title') },
  ]]
}

function fieldMenu(field: DatabaseFieldDTO) {
  const list = activeDatabase.value?.fields ?? []
  const index = list.findIndex(candidate => candidate.id === field.id)
  const sortGroup = field.type !== 'relation' && field.type !== 'media'
    ? [
        { label: 'Sort ascending', icon: 'i-ph-sort-ascending', onSelect: () => applySortRule(field.id, 'asc') },
        { label: 'Sort descending', icon: 'i-ph-sort-descending', onSelect: () => applySortRule(field.id, 'desc') },
      ]
    : []
  const groups: DropdownMenuItem[][] = [
    [
      ...sortGroup,
      { label: `Filter by ${field.name}`, icon: 'i-ph-funnel-simple', onSelect: () => filterByColumn(field.id) },
      ...(!showArchived.value ? [{ label: 'Hide in view', icon: 'i-ph-eye-slash', onSelect: () => setFieldVisible(field.id, false) }] : []),
    ],
  ]
  if (!showArchived.value && can(Permission.manageDatabases)) {
    groups.push([
      { label: 'Edit property', icon: 'i-ph-pencil-simple', onSelect: () => openEditField(field) },
      { label: 'Move left', icon: 'i-ph-arrow-left', disabled: index <= 0, onSelect: () => moveField(field, -1) },
      { label: 'Move right', icon: 'i-ph-arrow-right', disabled: index < 0 || index >= list.length - 1, onSelect: () => moveField(field, 1) },
    ])
    groups.push([
      { label: 'Move to Trash', icon: 'i-ph-trash', color: 'error' as const, onSelect: () => deleteField(field) },
    ])
  }
  return groups
}

const databaseMenu = computed(() => [[
  { label: 'Rename', icon: 'i-ph-pencil-simple', onSelect: openRenameDatabase },
], [
  { label: activeDatabase.value?.archivedAt ? 'Restore' : 'Archive', icon: 'i-ph-archive', onSelect: archiveDatabase },
  { label: 'Move to Trash', icon: 'i-ph-trash', color: 'error' as const, onSelect: deleteDatabase },
]])
const viewMenu = computed(() => activeView.value ? [
  viewLayoutChoices.map(choice => ({
    label: `Layout: ${choice.label}`,
    icon: choice.icon,
    disabled: activeView.value?.layout === choice.value,
    onSelect: () => void switchViewLayout(choice.value),
  })),
  [
    { label: 'View settings', icon: 'i-ph-sliders-horizontal', onSelect: () => openEditView(activeView.value!) },
    { label: 'Duplicate view', icon: 'i-ph-copy', onSelect: () => void duplicateActiveView() },
    { label: 'Add field', icon: 'i-ph-plus', onSelect: openCreateField },
  ],
  [
    { label: 'Move view to Trash', icon: 'i-ph-trash', color: 'error' as const, disabled: views.value.length <= 1, onSelect: () => deleteView(activeView.value!) },
  ],
] : [])

function retryLoad() {
  return Promise.all([resourcesQ.refetch(), databaseQ.refetch()])
}
</script>

<template>
  <div class="flex h-full min-h-0 min-w-0 flex-col">
    <main class="flex min-h-0 min-w-0 flex-1 flex-col">
      <LayoutPageHeader
        icon="i-ph-stack"
        :crumbs="activeDatabase ? [{ label: 'Data', to: '/data' }, { label: activeDatabase.name }] : [{ label: 'Data' }]"
        :loading="resourcesQ.isPending.value || (Boolean(activeDatabaseSummary) && databaseQ.isPending.value)"
      >
        <template #meta>
          <UBadge v-if="showArchived" label="Archived" color="neutral" variant="subtle" size="sm" />
        </template>
        <template #actions>
          <DataCsvTransfer v-if="activeDatabase && activeView" :database-id="activeDatabase.id" :view-id="activeView.id" :fields="activeDatabase.fields" :search="debouncedSearch" :date-from="activeView.layout === 'calendar' ? calendarRange.from : undefined" :date-to="activeView.layout === 'calendar' ? calendarRange.to : undefined" :writable="!showArchived && can(Permission.writeData)" />
          <DataBookmarkButton v-if="activeView" :server-id="serverId" target-type="database_view" :target-id="activeView.id" />
          <UDropdownMenu v-if="activeDatabase && can(Permission.manageDatabases)" :items="databaseMenu">
            <UButton color="neutral" variant="ghost" icon="i-ph-dots-three" aria-label="Database actions" />
          </UDropdownMenu>
          <UButton v-if="!showArchived && activeDatabase && can(Permission.writeData)" icon="i-ph-plus" :label="isMobile ? undefined : 'Record'" aria-label="New record" @click="addItem" />
        </template>
      </LayoutPageHeader>

      <LayoutViewToolbar v-if="activeDatabaseSummary && !showArchived" :model-value="activeDatabaseSummary.id" :items="tableTabs" label="Tables" @update:model-value="selectedDatabaseId = $event">
        <template #view-actions>
          <UButton v-if="can(Permission.manageDatabases)" color="neutral" variant="ghost" size="sm" icon="i-ph-plus" label="Add table" class="shrink-0" @click="createSibling" />
        </template>
      </LayoutViewToolbar>

      <LayoutViewToolbar v-if="viewTabs.length" :model-value="activeViewTab" :items="viewTabs" label="Database views" @update:model-value="selectView">
        <template #view-actions>
          <UButton v-if="!showArchived" color="neutral" variant="ghost" size="sm" icon="i-ph-plus" class="shrink-0" :disabled="!activeDatabase || !can(Permission.manageDatabases)" aria-label="Create view" @click="openCreateView" />
        </template>
        <template #actions>
          <!-- Filter & Sort are available to every reader; Manage data saves them to the shared view, others filter locally. -->
          <UPopover v-if="activeView && !showArchived" v-model:open="quickFiltersOpen" :content="{ align: 'end' }">
            <UButton :color="activeFilters.length ? 'primary' : 'neutral'" variant="ghost" size="sm" icon="i-ph-funnel-simple" :label="isMobile ? undefined : activeFilters.length ? `${activeFilters.length} ${activeFilters.length === 1 ? 'filter' : 'filters'}` : 'Filter'" aria-label="Filters" />
            <template #content><div class="w-[min(92vw,30rem)] p-3"><DataViewRules v-model:filters="quickFilters" :fields="fields" :members="members" show="filters" /></div></template>
          </UPopover>
          <UPopover v-if="activeView && !showArchived" v-model:open="quickSortsOpen" :content="{ align: 'end' }">
            <UButton :color="activeSorts.length ? 'primary' : 'neutral'" variant="ghost" size="sm" icon="i-ph-arrows-down-up" :label="isMobile ? undefined : activeSorts.length ? `${activeSorts.length} ${activeSorts.length === 1 ? 'sort' : 'sorts'}` : 'Sort'" aria-label="Sorts" />
            <template #content><div class="w-[min(92vw,28rem)] p-3"><DataViewRules v-model:sorts="quickSorts" :fields="fields" show="sorts" /></div></template>
          </UPopover>
          <UButton v-if="hasLocalViewOverrides" size="xs" color="neutral" variant="soft" label="Reset view" icon="i-ph-arrow-counter-clockwise" @click="resetLocalOverrides" />
          <UPopover v-if="activeView && !showArchived" v-model:open="propertiesOpen" :content="{ align: 'end' }">
            <UButton color="neutral" variant="ghost" size="sm" icon="i-ph-columns" :label="isMobile ? undefined : 'Properties'" aria-label="Properties" />
            <template #content>
              <div class="w-64 p-2">
                <p class="px-2 pb-1 text-xs font-medium text-muted">Shown in this view</p>
                <ul v-if="fields.length">
                  <li
                    v-for="field in fields"
                    :key="field.id"
                    :draggable="can(Permission.manageDatabases)"
                    class="flex items-center gap-2 rounded-md px-2 py-1.5 hover:bg-elevated"
                    :class="[can(Permission.manageDatabases) ? 'cursor-grab' : '', dragOverFieldId === field.id ? 'border-t-2 border-primary' : '']"
                    @dragstart="onFieldDragStart(field.id)"
                    @dragover.prevent="onFieldDragOver(field.id)"
                    @dragleave="onFieldDragLeave(field.id)"
                    @drop="dropFieldColumn(field)"
                    @dragend="draggedFieldId = null; dragOverFieldId = null"
                  >
                    <UIcon v-if="can(Permission.manageDatabases)" name="i-ph-dots-six-vertical" class="size-3.5 shrink-0 text-dimmed" />
                    <UIcon :name="fieldIcon(field.type)" class="size-4 shrink-0 text-dimmed" />
                    <span class="min-w-0 flex-1 truncate text-sm">{{ field.name }}</span>
                    <USwitch size="xs" :model-value="visibleFields.some(candidate => candidate.id === field.id)" :aria-label="`Show ${field.name}`" @update:model-value="setFieldVisible(field.id, Boolean($event))" />
                  </li>
                </ul>
                <p v-else class="px-2 py-2 text-xs text-muted">No fields yet.</p>
                <UButton v-if="can(Permission.manageDatabases)" label="Add field" icon="i-ph-plus" color="neutral" variant="ghost" size="xs" class="mt-1" @click="propertiesOpen = false; openCreateField()" />
              </div>
            </template>
          </UPopover>
          <UInput v-model="search" size="sm" icon="i-ph-magnifying-glass" placeholder="Search" aria-label="Search this view" class="w-28 sm:w-44" />
          <UDropdownMenu v-if="activeView && !showArchived && can(Permission.manageDatabases)" :items="viewMenu">
            <UButton color="neutral" variant="ghost" size="sm" icon="i-ph-sliders-horizontal" aria-label="View options" />
          </UDropdownMenu>
        </template>
      </LayoutViewToolbar>

      <!-- Notion-style live Filter & Sort pill bar -->
      <div
        v-if="activeView && !showArchived && (activeFilters.length || activeSorts.length)"
        class="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-default bg-muted/20 px-4 py-1.5 text-xs"
      >
        <div
          v-for="sort in activeSorts"
          :key="`sort:${sort.fieldId}`"
          class="inline-flex items-center overflow-hidden rounded-full border border-primary/30 bg-primary/10 text-primary"
        >
          <button
            type="button"
            class="flex items-center gap-1 px-2 py-0.5 font-medium hover:bg-primary/15"
            :title="`Click to reverse sort on ${fieldDisplayName(sort.fieldId)}`"
            @click="flipSort(sort.fieldId)"
          >
            <UIcon :name="sort.direction === 'asc' ? 'i-ph-arrow-up' : 'i-ph-arrow-down'" class="size-3" />
            <span>{{ fieldDisplayName(sort.fieldId) }}</span>
          </button>
          <button
            type="button"
            class="px-1.5 py-0.5 hover:bg-primary/20"
            :aria-label="`Remove sort on ${fieldDisplayName(sort.fieldId)}`"
            @click="removeSort(sort.fieldId)"
          >
            <UIcon name="i-ph-x" class="size-3" />
          </button>
        </div>

        <div
          v-for="(filter, idx) in activeFilters"
          :key="`filter:${idx}:${filter.fieldId}`"
          class="inline-flex items-center overflow-hidden rounded-full border border-default bg-default text-default"
        >
          <button
            type="button"
            class="flex items-center gap-1 px-2 py-0.5 hover:bg-elevated"
            @click="quickFiltersOpen = true"
          >
            <UIcon name="i-ph-funnel-simple" class="size-3 text-muted" />
            <span>{{ filterPillLabel(filter) }}</span>
          </button>
          <button
            type="button"
            class="px-1.5 py-0.5 text-muted hover:bg-elevated hover:text-default"
            aria-label="Remove filter"
            @click="removeFilterAt(idx)"
          >
            <UIcon name="i-ph-x" class="size-3" />
          </button>
        </div>

        <UButton size="xs" color="neutral" variant="ghost" icon="i-ph-plus" label="Filter" @click="quickFiltersOpen = true" />
      </div>

      <div v-if="resourcesQ.isPending.value || (activeDatabaseSummary && databaseQ.isPending.value)"><LayoutSkeleton variant="table" /></div>
      <LayoutLoadError v-else-if="resourcesQ.error.value || databaseQ.error.value" message="Data did not load." :retry="retryLoad" />
      <LayoutEmptyState v-else-if="!activeDatabase && showArchived" icon="i-ph-archive" title="Nothing archived" description="Databases you archive show up here." />
      <LayoutEmptyState v-else-if="!activeDatabase" icon="i-ph-table" title="No databases yet" description="A database holds structured records you can view as a table, board, calendar, or list.">
        <UButton v-if="can(Permission.manageDatabases)" icon="i-ph-plus" label="Create first database" @click="openCreateDatabase" />
      </LayoutEmptyState>
      <template v-else-if="activeView">
        <UAlert v-for="record in pendingRecords.filter(record => record.error)" :key="record.key" color="error" :title="`${record.title}: record not created`" :description="errorMessage(record.error)" class="mx-3 my-2">
          <template #actions>
            <UButton label="Retry creation" color="error" variant="soft" @click="newRecords.retry(record)" />
            <UButton label="Discard new record" color="neutral" variant="outline" @click="newRecords.discard(record)" />
          </template>
        </UAlert>
        <UAlert v-for="item in [...rowEdits.edits.values()].filter(edit => edit.item.databaseId === activeDatabase?.id && edit.error).map(edit => edit.item)" :key="item.id" color="error" :title="`${item.title}: changes not saved`" :description="errorMessage(rowEdits.edits.get(item.id)?.error)" class="mx-3 my-2">
          <template #actions>
            <UButton label="Save my changes" color="error" variant="soft" @click="retryItem(item)" />
            <UButton label="Discard my changes" color="neutral" variant="outline" @click="rowEdits.discard(item)" />
          </template>
        </UAlert>

        <div v-if="!visibleItems.length && activeView.layout !== 'calendar' && activeView.layout !== 'board' && activeView.layout !== 'table'" class="grid min-h-0 flex-1 place-items-center p-6 text-sm text-muted">{{ search ? 'No matching records' : 'No records in this view' }}</div>
        <div v-else-if="activeView.layout === 'table'" class="min-h-0 flex-1 overflow-auto">
          <!-- Notion-like grid: borderless cells, row actions on hover, a New record row, and + to add a field. -->
          <table class="table-fixed border-separate border-spacing-0 text-sm" :style="{ width: `${tableWidth}px` }">
            <thead class="sticky top-0 z-10 bg-default">
              <tr>
                <th class="sticky start-0 z-20 w-20 border-b border-e border-default bg-default px-1.5 text-center text-xs font-medium text-dimmed">
                  <div class="flex h-9 items-center justify-center">
                    <UCheckbox v-if="!showArchived && visibleItems.length" :model-value="allVisibleSelected" aria-label="Select all records" @update:model-value="toggleSelectAllRows" />
                    <span v-else>#</span>
                  </div>
                </th>
                <th class="sticky start-20 z-20 border-b border-e border-default bg-default p-0 text-start" :style="{ width: `${columnWidth('title')}px` }">
                  <UDropdownMenu :items="titleHeaderMenu()">
                    <button type="button" class="flex h-9 w-full items-center gap-1.5 px-3 text-xs font-medium text-muted hover:bg-elevated/60 hover:text-default">
                      <UIcon name="i-ph-text-t" class="size-4 shrink-0 text-dimmed" />
                      <span class="min-w-0 flex-1 truncate text-start">Title</span>
                      <UIcon v-if="sortDirectionFor('title')" :name="sortDirectionFor('title') === 'asc' ? 'i-ph-arrow-up' : 'i-ph-arrow-down'" class="size-3.5 shrink-0 text-primary" />
                    </button>
                  </UDropdownMenu>
                  <LayoutResizeHandle v-if="can(Permission.manageDatabases)" :model-value="columnWidth('title')" :min="DatabaseColumnWidth.min" :max="DatabaseColumnWidth.max" label="Resize Title column" @update:model-value="setColumnWidth('title', $event)" @end="saveColumnWidths" />
                </th>
                <th
                  v-for="field in visibleFields"
                  :key="field.id"
                  class="relative border-b border-e border-default bg-default p-0 text-start transition-colors"
                  :class="dragOverFieldId === field.id ? 'border-s-2 border-s-primary bg-primary/5' : ''"
                  :style="{ width: `${columnWidth(field.id)}px` }"
                  @dragover.prevent="onFieldDragOver(field.id)"
                  @dragleave="onFieldDragLeave(field.id)"
                  @drop="dropFieldColumn(field)"
                >
                  <UDropdownMenu :items="fieldMenu(field)">
                    <button
                      type="button"
                      :draggable="!showArchived && can(Permission.manageDatabases)"
                      class="flex h-9 w-full items-center gap-1.5 px-3 text-xs font-medium text-muted hover:bg-elevated/60 hover:text-default"
                      @dragstart="draggedFieldId = field.id"
                      @dragend="draggedFieldId = null; dragOverFieldId = null"
                    >
                      <UIcon :name="fieldIcon(field.type)" class="size-4 shrink-0 text-dimmed" />
                      <span class="min-w-0 flex-1 truncate text-start">{{ field.name }}</span>
                      <UIcon v-if="sortDirectionFor(field.id)" :name="sortDirectionFor(field.id) === 'asc' ? 'i-ph-arrow-up' : 'i-ph-arrow-down'" class="size-3.5 shrink-0 text-primary" />
                    </button>
                  </UDropdownMenu>
                  <LayoutResizeHandle v-if="can(Permission.manageDatabases)" :model-value="columnWidth(field.id)" :min="DatabaseColumnWidth.min" :max="DatabaseColumnWidth.max" :label="`Resize ${field.name} column`" @update:model-value="setColumnWidth(field.id, $event)" @end="saveColumnWidths" />
                </th>
                <th class="w-10 border-b border-default bg-default px-1 text-start">
                  <UPopover v-if="!showArchived && can(Permission.manageDatabases)" v-model:open="newFieldOpen" :content="{ align: 'end' }">
                    <UButton color="neutral" variant="ghost" size="xs" icon="i-ph-plus" aria-label="Add field" />
                    <template #content>
                      <form class="w-76 space-y-2 p-2.5" @submit.prevent="createFieldQuick">
                        <UInput v-model="fieldName" size="sm" placeholder="Field name" aria-label="Field name" autofocus class="w-full" @input="autoFilledFieldName = false" />
                        <div class="grid max-h-80 gap-0.5 overflow-x-hidden overflow-y-auto pe-0.5" role="radiogroup" aria-label="Field type">
                          <button
                            v-for="choice in fieldTypeChoices"
                            :key="choice.value"
                            type="button"
                            role="radio"
                            :aria-checked="fieldType === choice.value"
                            class="flex items-center gap-2 rounded-md px-2 py-1.5 text-start text-sm"
                            :class="fieldType === choice.value ? 'bg-accented text-highlighted' : 'text-default hover:bg-elevated'"
                            @click="selectQuickFieldType(choice.value)"
                          >
                            <UIcon :name="choice.icon" class="size-4 text-muted" />
                            <span class="min-w-0 flex-1 truncate">{{ choice.label }}</span>
                            <span class="truncate text-xs text-dimmed">{{ choice.hint }}</span>
                          </button>
                        </div>
                        <div v-if="hasFieldOptions(fieldType)" class="space-y-1.5">
                          <UInput v-model="fieldOptions" size="sm" placeholder="Options, separated by commas" aria-label="Options" class="w-full" />
                          <div v-if="parsedFieldOptions.length" class="flex flex-wrap gap-1">
                            <span
                              v-for="opt in parsedFieldOptions"
                              :key="opt"
                              class="rounded border px-1.5 py-0.5 text-[11px] font-medium"
                              :class="optionBadgeClass({ options: parsedFieldOptions, optionColors: fieldOptionColors }, opt)"
                            >{{ opt }}</span>
                          </div>
                        </div>
                        <USelect v-if="fieldType === 'relation'" v-model="fieldRelationDatabaseId" size="sm" :items="relationTargets" placeholder="Related database" aria-label="Related database" class="w-full" />
                        <UButton type="submit" block size="sm" label="Add field" :loading="saving" :disabled="!fieldFormComplete" />
                      </form>
                    </template>
                  </UPopover>
                </th>
              </tr>
            </thead>
            <tbody>
              <tr v-if="!visibleItems.length && search">
                <td :colspan="visibleFields.length + 3" class="border-b border-default px-4 py-6 text-center text-sm text-muted">No matching records</td>
              </tr>
              <tr
                v-for="(row, index) in tableRows"
                :key="row.key"
                class="group"
                :class="[
                  row.kind === 'saved' && selectedRowIds.has(row.item.id) ? 'bg-primary/5' : '',
                  row.kind === 'saved' && dragOverRowId === row.item.id ? 'border-t-2 border-t-primary' : '',
                ]"
                @dragover.prevent="onRowDragOver(row)"
                @dragleave="onRowDragLeave(row)"
                @drop="onRowDrop(row)"
              >
                <td class="sticky start-0 z-[2] w-20 border-b border-e border-default bg-default px-1.5 text-center text-xs text-dimmed group-hover:bg-elevated/40">
                  <div class="flex h-9 items-center justify-center gap-1">
                    <UIcon v-if="row.kind === 'draft'" name="i-ph-plus" class="size-3.5" />
                    <UIcon v-else-if="row.kind === 'pending' && row.record.error" name="i-ph-warning-circle" class="size-4 text-error" aria-label="Record not created" />
                    <span v-else-if="row.kind === 'pending' || rowEdits.edits.get(row.item.id)?.saving" class="size-1.5 animate-pulse rounded-full bg-primary" aria-label="Saving" />
                    <template v-else-if="row.kind === 'saved'">
                      <span
                        v-if="!showArchived && can(Permission.writeData)"
                        draggable="true"
                        class="cursor-grab text-dimmed opacity-0 hover:text-default group-hover:opacity-100"
                        title="Drag to reorder row"
                        @dragstart="draggedRowId = row.item.id"
                        @dragend="draggedRowId = null; dragOverRowId = null"
                      >
                        <UIcon name="i-ph-dots-six-vertical" class="size-3.5" />
                      </span>
                      <UCheckbox
                        v-if="!showArchived"
                        :model-value="selectedRowIds.has(row.item.id)"
                        :aria-label="`Select ${row.title}`"
                        class="transition-opacity"
                        :class="selectedRowIds.has(row.item.id) ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 focus-within:opacity-100'"
                        @update:model-value="toggleRowSelected(row.item.id)"
                      />
                      <UDropdownMenu v-if="!showArchived" :items="rowMenu(row.item)" :content="{ align: 'start' }">
                        <UButton
                          class="peer opacity-0 group-hover:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100 pointer-coarse:opacity-100"
                          color="neutral"
                          variant="ghost"
                          size="xs"
                          icon="i-ph-dots-three"
                          :aria-label="`${row.title} actions`"
                        />
                      </UDropdownMenu>
                      <span v-if="!selectedRowIds.has(row.item.id)" class="pointer-events-none absolute group-hover:invisible">{{ (page - 1) * pageSize + index + 1 }}</span>
                    </template>
                  </div>
                </td>
                <td class="df-cell sticky start-20 z-[2] border-b border-e border-default bg-default group-hover:bg-elevated/40" :data-new-record="row.kind === 'draft' ? '' : undefined">
                  <div :data-record-title="row.kind === 'saved' ? row.item.id : undefined" class="flex items-center">
                    <span v-if="row.kind === 'saved' && row.item.icon" class="ps-2.5 text-sm leading-none">{{ row.item.icon }}</span>
                    <UIcon v-else-if="row.kind === 'saved' && row.item.hasContent" name="i-ph-file-text" class="ms-2.5 size-3.5 shrink-0 text-dimmed" title="Has page content" />
                    <UInput
                      :model-value="row.title"
                      variant="none"
                      :aria-label="row.kind === 'draft' ? 'New record title' : 'Record title'"
                      :placeholder="row.kind === 'draft' ? 'New record' : undefined"
                      :disabled="showArchived || !can(Permission.writeData)"
                      class="min-w-0 flex-1"
                      :ui="{ base: row.kind === 'saved' && (row.item.icon || row.item.hasContent) ? 'h-9 ps-1.5 pe-16 font-medium text-highlighted' : 'h-9 px-3 pe-16 font-medium text-highlighted', trailing: 'pe-1.5' }"
                      @change="updateTableTitle(row, $event)"
                      @keydown.enter="enterTableTitle(row, $event)"
                    >
                      <template v-if="row.kind === 'saved'" #trailing>
                        <UTooltip v-if="outsideViewIds.has(row.item.id)" text="Doesn't match this view's filters. It hides when you leave the view.">
                          <UIcon name="i-ph-eye-slash" class="size-4 text-dimmed" aria-label="Outside this view's filters" />
                        </UTooltip>
                        <UButton label="Open" icon="i-ph-arrows-out-simple" size="xs" color="neutral" variant="soft" class="hidden group-hover:inline-flex pointer-coarse:inline-flex" :aria-label="`Open ${row.title}`" @click="openRecord(row.item)" />
                      </template>
                    </UInput>
                  </div>
                </td>
                <td v-for="field in visibleFields" :key="field.id" class="df-cell border-b border-e border-default group-hover:bg-elevated/40">
                  <div class="flex min-h-9 items-center">
                    <DataFieldEditor
                      :field="field"
                      :value="row.values[field.id]"
                      :item-id="row.kind === 'saved' ? row.item.id : null"
                      :ensure-item-id="row.kind === 'draft' && field.type === 'media' ? () => ensureDraftItemForMedia(row.key) : undefined"
                      :members="members"
                      :linked="linked"
                      :attachments="attachments"
                      :disabled="showArchived || !can(Permission.writeData)"
                      :can-manage-fields="!showArchived && can(Permission.manageDatabases)"
                      cell
                      @update="updateTableValue(row, field, $event)"
                      @linked="rememberLinked"
                      @attached="rememberAttachment"
                      @create-option="handleCreateOption(row, $event)"
                      @update-option-color="handleUpdateOptionColor"
                    />
                  </div>
                </td>
                <td class="border-b border-default" />
              </tr>
            </tbody>
            <tfoot v-if="visibleItems.length" class="text-xs text-dimmed">
              <tr>
                <td class="sticky start-0 z-[2] w-20 border-e border-default bg-default px-1.5 py-1.5" />
                <td class="sticky start-20 z-[2] border-e border-default bg-default px-2 py-1">
                  <UDropdownMenu :items="summaryMenuFor('title')">
                    <button type="button" class="flex h-6 w-full items-center justify-end gap-1 rounded px-1.5 text-xs text-dimmed hover:bg-elevated hover:text-default">
                      {{ summaryTextFor('title') || 'Calculate' }}
                    </button>
                  </UDropdownMenu>
                </td>
                <td v-for="field in visibleFields" :key="`sum:${field.id}`" class="border-e border-default px-2 py-1">
                  <UDropdownMenu :items="summaryMenuFor(field.id, field)">
                    <button type="button" class="flex h-6 w-full items-center justify-end gap-1 rounded px-1.5 text-xs text-dimmed hover:bg-elevated hover:text-default">
                      {{ summaryTextFor(field.id, field) || 'Calculate' }}
                    </button>
                  </UDropdownMenu>
                </td>
                <td />
              </tr>
            </tfoot>
          </table>

          <!-- Floating Bulk Selection Bar -->
          <div
            v-if="selectedRowIds.size"
            class="fixed bottom-5 left-1/2 z-30 flex -translate-x-1/2 items-center gap-2 rounded-xl border border-default bg-default/95 px-3 py-2 text-xs shadow-xl backdrop-blur"
          >
            <span class="font-medium text-highlighted">{{ selectedRowIds.size }} selected</span>
            <span class="h-4 w-px bg-default" />
            <UButton v-if="can(Permission.writeData)" size="xs" color="neutral" variant="soft" icon="i-ph-copy" label="Duplicate" @click="bulkDuplicateSelected" />
            <UButton v-if="can(Permission.manageDatabases)" size="xs" color="error" variant="soft" icon="i-ph-trash" label="Move to Trash" @click="bulkDeleteSelected" />
            <UButton size="xs" color="neutral" variant="ghost" icon="i-ph-x" aria-label="Clear selection" @click="selectedRowIds = new Set()" />
          </div>
        </div>

        <div v-else-if="activeView.layout === 'list'" class="min-h-0 flex-1 overflow-y-auto p-3">
          <div class="divide-y divide-default rounded-lg border border-default">
            <div v-for="item in visibleItems" :key="item.id" class="group flex cursor-pointer items-center gap-3 px-4 py-2.5 hover:bg-elevated" @click="openRecord(item)">
              <span v-if="item.icon" class="text-base leading-none">{{ item.icon }}</span>
              <UIcon v-else-if="item.hasContent" name="i-ph-file-text" class="size-4 shrink-0 text-dimmed" />
              <UInput :model-value="item.title" :data-record-title="item.id" variant="none" aria-label="Record title" :disabled="showArchived || !can(Permission.writeData)" class="min-w-48 flex-1" :ui="{ base: 'px-0 font-medium' }" @click.stop @change="updateTitle(item, $event)" />
              <span v-for="field in visibleFields.slice(0, 3)" :key="field.id" class="hidden max-w-48 min-w-0 sm:block"><DataFieldValue :field="field" :value="item.values[field.id]" :members="membersById" :linked="linked" :attachments="attachments" placeholder /></span>
              <UIcon name="i-ph-caret-right" class="size-4 shrink-0 text-dimmed" />
            </div>
          </div>
        </div>

        <div v-else-if="activeView.layout === 'board'" class="min-h-0 flex-1 overflow-auto p-3">
          <div class="flex min-h-full min-w-max gap-3">
            <section v-for="group in boardGroups" :key="group.key" class="w-72 shrink-0 rounded-xl bg-muted/50 p-2" @dragover.prevent @drop="dropBoard(group.key)">
              <header class="mb-2 flex items-center gap-2 px-1 text-sm font-medium">
                <span v-if="boardField?.type === 'select' && group.key" class="rounded-md border px-2 py-0.5 text-xs font-medium" :class="optionBadgeClass(boardField, group.key)">{{ group.label }}</span>
                <span v-else-if="boardField?.type === 'boolean'" class="inline-flex items-center gap-1 rounded-md border border-default bg-default px-2 py-0.5 text-xs font-medium text-default">
                  <UIcon :name="group.key === 'true' ? 'i-ph-check-square' : 'i-ph-square'" class="size-3.5" :class="group.key === 'true' ? 'text-primary' : 'text-dimmed'" />
                  {{ group.label }}
                </span>
                <span v-else-if="boardField?.type === 'person' && group.key" class="inline-flex items-center gap-1.5 text-xs font-medium text-highlighted">
                  <UAvatar :src="membersById[group.key] ? userAvatarSrc(membersById[group.key]!) ?? undefined : undefined" :alt="group.label" :text="group.label.slice(0, 1).toUpperCase()" size="2xs" />
                  <span class="truncate">{{ group.label }}</span>
                </span>
                <span v-else class="text-xs text-muted">{{ group.label }}</span>
                <span class="text-xs text-dimmed">{{ group.total }}</span>
              </header>
              <div class="space-y-2">
                <article v-for="item in group.items" :key="item.id" :draggable="!showArchived && can(Permission.writeData)" class="cursor-pointer overflow-hidden rounded-lg border border-default bg-default shadow-xs transition-shadow hover:shadow-sm" @dragstart="draggedItemId = item.id" @click="openRecord(item)">
                  <template v-if="cardCoverFor(item, fields, attachments, activeView.config.cardCover)">
                    <div
                      v-if="cardCoverFor(item, fields, attachments, activeView.config.cardCover)?.kind === 'gradient'"
                      class="h-24 w-full"
                      :style="{ background: (cardCoverFor(item, fields, attachments, activeView.config.cardCover) as { css: string }).css }"
                    />
                    <img
                      v-else
                      :src="serverUrl((cardCoverFor(item, fields, attachments, activeView.config.cardCover) as { src: string }).src)"
                      alt=""
                      class="h-32 w-full object-cover"
                    >
                  </template>
                  <div class="p-3">
                    <p class="flex items-center gap-1.5 font-medium text-highlighted">
                      <span v-if="item.icon">{{ item.icon }}</span>
                      <UIcon v-else-if="item.hasContent" name="i-ph-file-text" class="size-3.5 shrink-0 text-dimmed" />
                      <span class="truncate">{{ item.title }}</span>
                    </p>
                    <dl class="mt-2 space-y-1 text-xs text-muted">
                      <div v-for="field in visibleFields.filter(field => field.id !== boardField?.id).slice(0, 3)" :key="field.id" class="flex items-start gap-2">
                        <dt class="shrink-0">{{ field.name }}</dt>
                        <dd class="ml-auto min-w-0 max-w-40 text-default"><DataFieldValue :field="field" :value="item.values[field.id]" :members="membersById" :linked="linked" :attachments="attachments" placeholder /></dd>
                      </div>
                    </dl>
                  </div>
                </article>
              </div>
              <UButton
                v-if="!showArchived && can(Permission.writeData) && boardField"
                label="New"
                icon="i-ph-plus"
                size="xs"
                color="neutral"
                variant="ghost"
                block
                class="mt-2 justify-start"
                @click="addItemInGroup(boardGroupInitialValues(boardField, group.key))"
              />
              <div v-if="group.total > 10" class="mt-2 flex items-center justify-between gap-1 text-xs text-muted">
                <UButton icon="i-ph-caret-left" :aria-label="`Previous ${group.label} records`" size="xs" variant="ghost" :disabled="(groupPages[group.key] ?? 1) <= 1 || databaseQ.isFetching.value" @click="groupPage(group.key, -1)" />
                <span>Page {{ groupPages[group.key] ?? 1 }} / {{ Math.ceil(group.total / 10) }}</span>
                <UButton icon="i-ph-caret-right" :aria-label="`Next ${group.label} records`" size="xs" variant="ghost" :disabled="(groupPages[group.key] ?? 1) * 10 >= group.total || databaseQ.isFetching.value" @click="groupPage(group.key, 1)" />
              </div>
            </section>
          </div>
        </div>

        <div v-else-if="activeView.layout === 'gallery'" class="min-h-0 flex-1 overflow-y-auto p-3">
          <!-- Visual Gallery cards with Media / Page cover previews, like Notion. -->
          <ul class="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            <li v-for="item in visibleItems" :key="item.id">
              <article class="flex h-full cursor-pointer flex-col overflow-hidden rounded-xl border border-default bg-default shadow-xs transition-shadow hover:shadow-md" @click="openRecord(item)">
                <template v-if="cardCoverFor(item, fields, attachments, activeView.config.cardCover)">
                  <div
                    v-if="cardCoverFor(item, fields, attachments, activeView.config.cardCover)?.kind === 'gradient'"
                    class="aspect-[16/10] w-full shrink-0"
                    :style="{ background: (cardCoverFor(item, fields, attachments, activeView.config.cardCover) as { css: string }).css }"
                  />
                  <img
                    v-else
                    :src="serverUrl((cardCoverFor(item, fields, attachments, activeView.config.cardCover) as { src: string }).src)"
                    alt=""
                    loading="lazy"
                    class="aspect-[16/10] w-full shrink-0 object-cover"
                  >
                </template>
                <div v-else-if="activeView.config.cardCover !== 'none'" class="flex aspect-[16/10] w-full shrink-0 items-center justify-center bg-muted/40 text-3xl text-dimmed">
                  <span v-if="item.icon">{{ item.icon }}</span>
                  <UIcon v-else name="i-ph-file-text" class="size-8 opacity-40" />
                </div>
                <div class="flex flex-1 flex-col gap-2 p-4">
                  <p class="flex items-center gap-1.5 truncate font-medium text-highlighted">
                    <span v-if="item.icon">{{ item.icon }}</span>
                    <span class="truncate">{{ item.title }}</span>
                  </p>
                  <dl class="space-y-1.5 text-xs">
                    <div v-for="field in visibleFields.slice(0, 5)" :key="field.id" class="flex items-start gap-2">
                      <dt class="flex w-24 shrink-0 items-center gap-1 truncate text-muted"><UIcon :name="fieldIcon(field.type)" class="size-3.5 shrink-0 text-dimmed" />{{ field.name }}</dt>
                      <dd class="min-w-0 flex-1"><DataFieldValue :field="field" :value="item.values[field.id]" :members="membersById" :linked="linked" :attachments="attachments" placeholder /></dd>
                    </div>
                  </dl>
                </div>
              </article>
            </li>
          </ul>
        </div>

        <div v-else class="min-h-0 flex-1 overflow-auto p-3">
          <div class="mb-3 flex items-center gap-2">
            <UButton color="neutral" variant="ghost" icon="i-ph-caret-left" aria-label="Previous month" @click="changeCalendarMonth(-1)" />
            <span class="min-w-40 text-center font-medium">{{ calendarTitle }}</span>
            <UButton color="neutral" variant="ghost" icon="i-ph-caret-right" aria-label="Next month" @click="changeCalendarMonth(1)" />
            <UButton color="neutral" variant="soft" size="xs" label="Today" @click="goCalendarToday" />
          </div>
          <div class="grid min-w-[700px] grid-cols-7 border-s border-t border-default text-xs">
            <div v-for="day in ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']" :key="day" class="border-b border-e border-default bg-muted px-2 py-1.5 font-medium text-muted">{{ day }}</div>
            <div
              v-for="day in calendarDays"
              :key="day.key"
              class="group/day min-h-28 border-b border-e border-default p-1.5"
              :class="day.current ? 'bg-default' : 'bg-muted/30 text-dimmed'"
              @dragover.prevent
              @drop="dropCalendarDay(day.key)"
            >
              <div class="flex items-center justify-between">
                <span>{{ day.date.getDate() }}<span v-if="day.total" class="ms-1.5 text-dimmed">{{ day.total }}</span></span>
                <UButton
                  v-if="!showArchived && can(Permission.writeData) && activeView.config.dateFieldId"
                  icon="i-ph-plus"
                  size="xs"
                  color="neutral"
                  variant="ghost"
                  :aria-label="`Add record on ${day.key}`"
                  class="opacity-0 group-hover/day:opacity-100"
                  @click="addItemInGroup({ [activeView.config.dateFieldId]: day.key })"
                />
              </div>
              <div class="mt-1 space-y-1">
                <button
                  v-for="item in day.items"
                  :key="item.id"
                  type="button"
                  :draggable="!showArchived && can(Permission.writeData)"
                  class="block w-full truncate rounded bg-primary/10 px-1.5 py-1 text-start text-default hover:bg-primary/20"
                  @dragstart="draggedItemId = item.id"
                  @click="openRecord(item)"
                >{{ item.icon ? `${item.icon} ` : '' }}{{ item.title }}</button>
              </div>
              <div v-if="day.total > 10" class="mt-1 flex items-center justify-between text-xs">
                <UButton icon="i-ph-caret-left" :aria-label="`Previous records on ${day.key}`" size="xs" variant="ghost" :disabled="(groupPages[day.key] ?? 1) <= 1 || databaseQ.isFetching.value" @click="groupPage(day.key, -1)" />
                <span>{{ groupPages[day.key] ?? 1 }}/{{ Math.ceil(day.total / 10) }}</span>
                <UButton icon="i-ph-caret-right" :aria-label="`Next records on ${day.key}`" size="xs" variant="ghost" :disabled="(groupPages[day.key] ?? 1) * 10 >= day.total || databaseQ.isFetching.value" @click="groupPage(day.key, 1)" />
              </div>
            </div>
          </div>
          <p class="mt-2 text-xs text-muted">Drag cards onto another day to reschedule. Records without a date stay available in Table or List views.</p>
        </div>

        <div v-if="databaseQ.data.value && !['board', 'calendar'].includes(activeView.layout) && databaseQ.data.value.total > pageSize" class="flex shrink-0 justify-end border-t border-default px-4 py-2"><UPagination v-model:page="page" :total="databaseQ.data.value.total" :items-per-page="pageSize" /></div>
      </template>
    </main>

    <UModal v-model:open="showDatabaseForm" :title="editingDatabaseId ? 'Rename table' : siblingStoreId ? 'Add table' : 'Create database'">
      <template #body>
        <UFormField label="Name"><UInput v-model="databaseName" autofocus class="w-full" @keyup.enter="saveDatabase" /></UFormField>
        <UFormField v-if="!editingDatabaseId" label="Template" class="mt-4" :description="dataTemplates.find(item => item.value === databaseTemplate)?.description"><USelect v-model="databaseTemplate" :items="dataTemplates" class="w-full" /></UFormField>
      </template>
      <template #footer>
        <UButton color="neutral" variant="ghost" label="Cancel" @click="showDatabaseForm = false" />
        <UButton label="Save" :loading="saving" :disabled="!databaseName.trim()" @click="saveDatabase" />
      </template>
    </UModal>

    <UModal v-model:open="showViewForm" :title="editingViewId ? 'View settings' : 'Create view'">
      <template #body>
        <div class="space-y-5">
          <UFormField label="Name"><UInput v-model="viewName" autofocus class="w-full" /></UFormField>
          <UFormField label="Layout"><USelect v-model="viewLayout" :items="viewLayoutChoices" class="w-full" /></UFormField>
          <UFormField v-if="viewLayout === 'board'" label="Group cards by">
            <USelect v-model="viewGroupFieldId" :items="boardGroupFields.map(field => ({ label: field.name, value: field.id }))" placeholder="Choose a Select, Checkbox, or Person field" class="w-full" />
            <p v-if="!boardGroupFields.length" class="mt-1 text-xs text-warning">Create a Select, Checkbox, or Person field before using a board.</p>
          </UFormField>
          <UFormField v-if="viewLayout === 'calendar'" label="Date field">
            <USelect v-model="viewDateFieldId" :items="dateFields.map(field => ({ label: field.name, value: field.id }))" placeholder="Choose a Date field" class="w-full" />
            <p v-if="!dateFields.length" class="mt-1 text-xs text-warning">Create a Date field before using a calendar.</p>
          </UFormField>
          <UFormField v-if="viewLayout === 'gallery' || viewLayout === 'board'" label="Card cover preview">
            <USelect v-model="viewCardCover" :items="cardCoverChoices" class="w-full" />
          </UFormField>

          <fieldset>
            <legend class="mb-2 text-sm font-medium">Visible fields</legend>
            <div v-if="activeDatabase?.fields.length" class="grid grid-cols-2 gap-2">
              <UCheckbox
                v-for="field in activeDatabase.fields"
                :key="field.id"
                :label="field.name"
                :model-value="viewVisibleFieldIds.includes(field.id)"
                @update:model-value="toggleVisibleField(field.id, Boolean($event))"
              />
            </div>
            <p v-else class="text-xs text-muted">This database has no custom fields.</p>
          </fieldset>

          <DataViewRules v-model:filters="viewFilters" v-model:sorts="viewSorts" :fields="fields" :members="members" />
        </div>
      </template>
      <template #footer>
        <UButton color="neutral" variant="ghost" label="Cancel" @click="showViewForm = false" />
        <UButton
          label="Save"
          :loading="saving"
          :disabled="!canSaveView"
          @click="saveView"
        />
      </template>
    </UModal>

    <UModal v-model:open="showFieldForm" :title="editingFieldId ? 'Edit field' : 'Create field'">
      <template #body>
        <div class="space-y-4">
          <UFormField label="Name"><UInput v-model="fieldName" autofocus class="w-full" /></UFormField>
          <UFormField label="Type">
            <USelect v-model="fieldType" :items="fieldTypeChoices" :disabled="Boolean(editingFieldId)" class="w-full" />
          </UFormField>
          <UFormField v-if="hasFieldOptions(fieldType)" label="Options" description="Separate options with commas.">
            <UInput v-model="fieldOptions" placeholder="New, In progress, Done" class="w-full" @keyup.enter="saveField" />
            <div v-if="parsedFieldOptions.length" class="mt-2.5 space-y-1.5">
              <p class="text-xs text-muted">Option colors</p>
              <div v-for="opt in parsedFieldOptions" :key="opt" class="flex items-center justify-between gap-2 rounded-md border border-default px-2 py-1">
                <span class="truncate rounded border px-1.5 py-0.5 text-xs font-medium" :class="optionBadgeClass({ options: parsedFieldOptions, optionColors: fieldOptionColors }, opt)">{{ opt }}</span>
                <div class="flex items-center gap-1">
                  <button
                    v-for="color in DatabaseOptionColors"
                    :key="color"
                    type="button"
                    class="size-3.5 rounded-full border transition-transform hover:scale-125"
                    :class="[OPTION_COLOR_DOTS[color], optionColorFor({ options: parsedFieldOptions, optionColors: fieldOptionColors }, opt) === color ? 'ring-2 ring-highlighted ring-offset-1' : 'border-transparent']"
                    :aria-label="`${opt} color ${color}`"
                    @click="fieldOptionColors = { ...fieldOptionColors, [opt]: color }"
                  />
                </div>
              </div>
            </div>
          </UFormField>
          <UFormField v-if="fieldType === 'relation'" label="Related database" description="Records of this database can be linked from each record.">
            <USelect v-model="fieldRelationDatabaseId" :items="relationTargets" :disabled="Boolean(editingFieldId)" placeholder="Choose a database" class="w-full" />
          </UFormField>
        </div>
      </template>
      <template #footer>
        <UButton color="neutral" variant="ghost" label="Cancel" @click="showFieldForm = false" />
        <UButton label="Save" :loading="saving" :disabled="!fieldFormComplete" @click="saveField" />
      </template>
    </UModal>

    <DataRecordPanel
      v-model:open="panelOpen"
      :item="panelItem"
      :fields="fields"
      :database-name="activeDatabase?.name ?? ''"
      :members="members"
      :linked="linked"
      :attachments="attachments"
      :can-write="!showArchived && can(Permission.writeData)"
      :can-manage-fields="!showArchived && can(Permission.manageDatabases)"
      :can-delete="!showArchived && can(Permission.manageDatabases)"
      :saving="Boolean(panelItem && rowEdits.edits.get(panelItem.id)?.saving)"
      :loading="Boolean(selectedRecordId) && !panelItem && recordQ.isPending.value"
      @update="panelItem && updateRecord(panelItem, $event)"
      @linked="rememberLinked"
      @attached="rememberAttachment"
      @create-option="panelItem && handleCreateOption(panelItem, $event)"
      @update-option-color="handleUpdateOptionColor"
      @delete="panelItem && deleteItem(panelItem)"
    />

    <UModal v-model:open="showConfirm" :title="confirmTitle">
      <template #body><p class="text-sm text-muted">You can restore this from Trash in Data.</p></template>
      <template #footer>
        <UButton color="neutral" variant="ghost" label="Cancel" @click="showConfirm = false" />
        <UButton color="error" label="Move to Trash" :loading="saving" @click="confirmMutation" />
      </template>
    </UModal>
  </div>
</template>

<style scoped>
/* Borderless cells show where you are editing with an outline, like Notion. */
.df-cell:focus-within {
  background: var(--ui-bg-elevated);
  box-shadow: inset 0 0 0 2px color-mix(in oklab, var(--ui-primary) 65%, transparent);
}
</style>
