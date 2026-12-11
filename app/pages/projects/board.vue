<script setup lang="ts">
import { useBrowserPageTitle } from '~/composables/useBrowserTabTitle'
import { useSavedItems } from '~/composables/useSavedItems'
import { useSafeLocalStorage } from '~/composables/useSafeLocalStorage'
import { onBeforeUnmount, watchEffect } from 'vue'
import { useSwipeToClose } from '~/composables/useSwipeToClose'
import { useRightPanelContext } from '~/composables/useRightPanelContext'
import { useQuery, useQueryClient } from '@tanstack/vue-query'
import type { DropdownMenuItem } from '@nuxt/ui'
import { changedTaskFields, refreshedTaskEdit, taskEditFields } from '~/utils/task-edit'
import type { CodeEnvironment } from '~~/shared/code-environments'
import { hasPermission, Permission } from '~~/shared/permissions'
import type {
  ChannelDTO,
  MemberDTO,
  TaskAgentDTO,
  TaskBoardDTO,
  TaskDetailDTO,
  TaskRelationDTO,
  TaskLabelDTO,
  TaskDTO,
  TaskMessageDraftDTO,
  TaskPriority,
  TaskAttachmentDTO,
  TaskStatus,
} from '~~/shared/types'
import { SHOTS_BOARD_NAME, type RecordingClip, type RecordingLimitsDTO } from '~~/shared/task-recordings'
import { taskStatuses, taskStatusLabels } from '~~/shared/task-status'
import { BOARD_ROUTE, boardPath } from '~~/shared/paths'
import { boardOrderAfterMove } from '~~/shared/project-navigation'
import { factoryStateLabel } from '~~/shared/software-factory'

definePageMeta({ layout: 'server', middleware: ['auth', 'manage-tasks'] })

const session = useSessionStore()
const { serverId } = useServer()
const { can, canAnyProject } = useRoleGrants()
const isMobile = useIsMobile()
const { api, serverUrl } = useApi()
const qc = useQueryClient()
const toast = useToast()
const startingRun = ref(false)
async function runTask(task: TaskDetailDTO) {
  if (startingRun.value || !task.assigneeId) return
  startingRun.value = true
  // Starting from the task dialog: if it is closed (Escape) while the Run is admitted,
  // stay on the board instead of navigating away from where the person now is.
  const openedFrom = selectedTaskId.value
  try {
    let channelId = task.channelId || task.discussionChannelId
    if (!channelId) {
      const discussion = await api<{ channelId: string }>(`/api/tasks/${task.id}/discussion`, { method: 'POST' })
      channelId = discussion.channelId
      if (!channelId) throw new Error('The task discussion is not ready. Refresh the task before starting the agent.')
      void qc.invalidateQueries({ queryKey: ['task'] })
    }
    const result = await api<{ run: { id: string } }>('/api/agent-runs', { method: 'POST', body: {
      agentId: task.assigneeId, taskId: task.id, channelId,
      prompt: `${task.title}\n\n${task.description}`, idempotencyKey: crypto.randomUUID(),
    } })
    if (openedFrom && selectedTaskId.value !== openedFrom) {
      toast.add({ title: 'Agent run started', color: 'success', actions: [{ label: 'Open run', onClick: () => { void navigateTo(`/runs/${result.run.id}`) } }] })
      return
    }
    await navigateTo(`/runs/${result.run.id}`)
  } catch (error) { toast.add({ title: errorMessage(error), color: 'error' }) }
  finally { startingRun.value = false }
}

async function runSelectedTask() {
  if (selectedTask.value && !taskRunProblem.value) await runTask(selectedTask.value)
}

/**
 * What keeps an agent from working on a task, with where to fix it. In a project, work is granted
 * by a project policy (Developer, for example), not by the agent's Server role.
 */
type RunFix = { label: string; to: string; grant?: { projectId: string; memberId: string; permissions: number } }
function agentRunProblem(task: { assigneeId?: string | null; projectId?: string | null }): { message: string; fix?: RunFix } | null {
  const agent = agents.value.find(item => item.id === task.assigneeId)
  if (agent?.status === 'paused') return { message: 'Resume the assigned agent in Agents before starting this task.' }
  if (!agent || agent.status !== 'active') return { message: 'Assign an active agent to this task.' }
  const member = membersQ.data.value?.members.find(item => item.user.id === task.assigneeId)
  if (!member || member.user.kind !== 'agent') return { message: 'Assign an active agent to this task.' }
  const allowed = (permission: number) => !member.role.permissions || hasPermission(member.role.permissions, permission)
    || Boolean(task.projectId && member.projectPolicies?.some(grant => grant.projectId === task.projectId && hasPermission(grant.permissions, permission)))
  const lacking = ([[Permission.readTasks, 'Read tasks'], [Permission.executeTasks, 'Execute assigned tasks'], [Permission.sendMessages, 'Send messages'], ...(task.projectId ? [[Permission.readProjects, 'Read projects']] as const : [])] as const)
    .filter(([permission]) => !allowed(permission))
  const missing = lacking.map(([, label]) => label)
  if (!missing.length) return null
  const name = member.user.displayName
  if (task.projectId) {
    const project = projectsQ.data.value?.projects?.find(item => item.id === task.projectId)?.name ?? 'this project'
    return { message: `${name} cannot work on tasks in ${project} yet. Give ${name} the Developer policy in the project's access.`,
      fix: { label: 'Open project access', to: `/projects/${task.projectId}`, grant: { projectId: task.projectId, memberId: member.user.id, permissions: lacking.reduce((all, [permission]) => all | permission, 0) } } }
  }
  return { message: `${name}’s role needs ${missing.join(', ')}. Put this task in a project and give ${name} the Developer policy there, or choose a role that allows it in Server settings → Agents.` }
}

const granting = ref(false)
/** Assign the project's Developer policy, or the narrowest policy that covers what is missing. */
async function grantProjectWork(grant: NonNullable<RunFix['grant']>) {
  granting.value = true
  try {
    const access = await api<{ policies: { id: string; name: string; permissions: number }[]; canManage: boolean }>(`/api/projects/${grant.projectId}/access`)
    const covering = access.policies.filter(policy => hasPermission(policy.permissions, grant.permissions))
    const policy = covering.find(item => item.name === 'Developer') ?? covering.sort((a, b) => a.permissions.toString(2).replaceAll('0', '').length - b.permissions.toString(2).replaceAll('0', '').length)[0]
    if (!access.canManage || !policy) { await navigateTo(`/projects/${grant.projectId}`); return }
    await api(`/api/projects/${grant.projectId}/access`, { method: 'POST', body: { policyId: policy.id, memberId: grant.memberId } })
    await membersQ.refetch()
    toast.add({ title: `${policy.name} access given in this project`, color: 'success' })
  } catch (error) { toast.add({ title: errorMessage(error), color: 'error' }) }
  finally { granting.value = false }
}
const taskRunFix = computed(() => selectedTask.value ? agentRunProblem(selectedTask.value)?.fix : undefined)
const taskRunProblem = computed(() => {
  const task = selectedTask.value
  if (!task) return 'Choose a task to run.'
  if (task.archivedAt) return 'Restore this task before starting its agent.'
  if (taskDirty.value) return 'Save your task changes before starting the agent.'
  return agentRunProblem(task)?.message ?? ''
})
const newTaskRunProblem = computed(() => agents.value.some(agent => agent.id === newTask.assigneeId) ? agentRunProblem(newTask) : null)
/** Board and the archived view live in the URL so the sidebar can link to them. */
const route = useRoute()
const nav = useNavActions()
const showArchived = computed({
  get: () => route.query.archived === '1',
  set: value => void navigateTo(boardPath(null, value)),
})
const selectedBoardId = computed({
  get: () => String(route.query.board || '') || null,
  set: value => void navigateTo(boardPath(value, showArchived.value)),
})
/**
 * The open task is `?task=` on the board. Closing it (including Escape on a deep link)
 * always lands on this board with the rest of the query intact, never on another page.
 */
const selectedTaskId = computed({
  get: () => String(route.query.task || '') || null,
  set: value => void navigateTo({ path: BOARD_ROUTE, query: { ...route.query, task: value || undefined } }),
})
const taskSearch = ref('')
const showBoardForm = ref(false)
const showTaskForm = ref(false)
const showLabels = ref(false)
const showConfirm = ref(false)
const saving = ref(false)
const draggedTaskId = ref<string | null>(null)
const confirmAction = shallowRef<null | (() => Promise<void>)>(null)
const confirmTitle = ref('')

const agentsQ = useQuery({
  queryKey: computed(() => ['agents', serverId.value]),
  queryFn: () => api<{ agents: TaskAgentDTO[] }>(`/api/servers/${serverId.value}/task-agents`),
  enabled: computed(() => Boolean(serverId.value)),
})
const environmentsQ = useQuery({
  queryKey: ['code-environments'], queryFn: () => api<{ environments: CodeEnvironment[] }>('/api/code-environments'), enabled: computed(() => canAnyProject(Permission.useComputer)),
})
const projectsQ = useQuery({ queryKey: computed(() => ['projects', serverId.value]), queryFn: () => api<{ projects: { id: string; name: string; archivedAt: string | null }[] }>(`/api/servers/${serverId.value}/projects`), enabled: computed(() => canAnyProject(Permission.readProjects)) })
const environmentOptions = computed(() => [{ label: 'No repository', value: null }, ...(environmentsQ.data.value?.environments ?? []).filter(item => item.enabled).map(item => ({ label: item.name, value: item.id }))])
const membersQ = useQuery({
  queryKey: computed(() => ['members', serverId.value]),
  queryFn: () => api<{ members: MemberDTO[] }>(`/api/servers/${serverId.value}/members`),
  enabled: computed(() => Boolean(serverId.value)),
})
const boardsQ = useQuery({
  queryKey: computed(() => ['boards', serverId.value, showArchived.value]),
  queryFn: () => api<{ boards: TaskBoardDTO[] }>(`/api/servers/${serverId.value}/boards`, { query: { archived: showArchived.value } }),
  enabled: computed(() => Boolean(serverId.value)),
})
const channelsQ = useQuery({
  queryKey: computed(() => ['channels', serverId.value]),
  queryFn: () => api<{ channels: ChannelDTO[] }>(`/api/servers/${serverId.value}/channels`),
  enabled: computed(() => Boolean(serverId.value)),
})
const taskQ = useQuery({
  queryKey: computed(() => ['task', selectedTaskId.value]),
  queryFn: () => api<{ task: TaskDetailDTO }>(`/api/tasks/${selectedTaskId.value}`),
  enabled: computed(() => Boolean(selectedTaskId.value)),
})

const allBoards = computed(() => boardsQ.data.value?.boards ?? [])
const allTasks = computed(() => allBoards.value.flatMap(board => board.tasks))
const tasksById = computed(() => new Map(allTasks.value.map(task => [task.id, task])))
const inProject = computed(() => {
  const project = String(route.query.project || '')
  return project ? allBoards.value.filter(board => board.tasks.some(task => task.projectId === project)) : allBoards.value
})
const { activeBoardId, lastBoardId, remember: rememberBoard } = useBoardChoice(() => serverId.value || '')
const boards = computed(() => showArchived.value
  ? inProject.value.filter(board => Boolean(board.archivedAt) || board.tasks.some(task => Boolean(task.archivedAt)))
  : inProject.value)
/** The board asked for, or the open Task's, or the one last chosen on this device. */
const activeBoard = computed(() => boards.value.find(board => board.id === selectedBoardId.value)
  ?? boards.value.find(board => board.id === selectedTask.value?.boardId)
  ?? (showArchived.value ? null : boards.value.find(board => board.id === lastBoardId.value))
  ?? boards.value[0] ?? null)
const boardTasks = computed(() => {
  const board = activeBoard.value
  if (!board) return []
  const tasks = route.query.project ? board.tasks.filter(t => t.projectId === String(route.query.project)) : board.tasks
  if (!showArchived.value) return tasks
  return board.archivedAt ? tasks : tasks.filter(task => Boolean(task.archivedAt))
})
const activeTasks = computed(() => {
  const query = taskSearch.value.trim().toLocaleLowerCase().replace(/^#/u, '')
  if (!query) return boardTasks.value
  return boardTasks.value.filter(task => [String(task.number), task.title, task.description]
    .some(value => value.toLocaleLowerCase().includes(query)))
})
const agents = computed(() => agentsQ.data.value?.agents ?? [])
const channels = computed(() => (channelsQ.data.value?.channels ?? []).filter(channel => channel.type === 'text' && channel.visibility === 'server'))
const selectedTask = computed(() => taskQ.data.value?.task ?? null)
useBrowserPageTitle((route) => {
  const task = selectedTask.value
  return task && route.path === BOARD_ROUTE && route.query.task === task.id ? taskLabel(task) : undefined
})

/** A board id that no longer resolves (deleted, archived away) falls back to the first one. */
watch([boards, selectedBoardId], ([value, id]) => {
  if (!id || !value.length) return
  if (!value.some(board => board.id === id)) selectedBoardId.value = value[0]?.id ?? null
}, { immediate: true })

watch(showArchived, () => {
  selectedTaskId.value = null
})

watch(() => activeBoard.value?.id, (id) => { activeBoardId.value = id ?? null }, { immediate: true })
watch(selectedBoardId, (id) => { if (id && !showArchived.value) rememberBoard(id) }, { immediate: true })

const taskPlace = computed(() => {
  const board = activeBoard.value
  if (!board) return []
  return [{ label: board.name, to: boardPath(board.id, showArchived.value) }]
})
const boardCrumbs = computed(() => {
  if (!activeBoard.value) return [{ label: 'Tasks' }]
  const place = taskPlace.value
  return selectedTask.value ? [...place, { label: taskLabel(selectedTask.value) }] : [...place.slice(0, -1), { label: place.at(-1)!.label }]
})

const columns = taskStatuses.map(status => ({ status, label: taskStatusLabels[status] }))
const boardViews = [
  { value: 'board', label: 'Board', icon: 'i-ph-kanban' },
  { value: 'list', label: 'List', icon: 'i-ph-list-bullets' },
] as const
const boardView = useSafeLocalStorage<typeof boardViews[number]['value']>('zugoid:task-board-view', 'board', { initOnMounted: true, writeDefaults: false })
const isListView = computed(() => boardView.value === 'list')
const listProperties = [
  { key: 'assigneeName', label: 'Assignee name', icon: 'i-ph-user' },
  { key: 'dueDate', label: 'Due date', icon: 'i-ph-calendar' },
  { key: 'priority', label: 'Priority', icon: 'i-ph-flag' },
  { key: 'labels', label: 'Labels', icon: 'i-ph-tag' },
  { key: 'parentTask', label: 'Parent task', icon: 'i-ph-tree-structure' },
] as const
type ListProperty = typeof listProperties[number]['key']
const shownListProperties = useSafeLocalStorage<ListProperty[]>('zugoid:task-list-properties', [], { initOnMounted: true, writeDefaults: false })
const shownListPropertySet = computed(() => new Set(shownListProperties.value))

function setListProperty(key: ListProperty, show: boolean) {
  const next = new Set(shownListProperties.value)
  if (show) next.add(key)
  else next.delete(key)
  shownListProperties.value = [...next]
}

const activeStatus = ref<TaskStatus>('backlog')
const statusGroups = computed(() => columns.map(column => ({
  ...column,
  tasks: activeTasks.value.filter(task => task.status === column.status),
})))
const statusTabs = computed(() => statusGroups.value.map(group => ({ value: group.status, label: group.label, count: group.tasks.length })))
const visibleColumns = computed(() => isListView.value
  ? statusGroups.value.filter(group => group.status === activeStatus.value)
  : statusGroups.value)

// On a phone one column fills the screen, and a swipe or a tab moves to the next.
const columnsEl = ref<HTMLElement | null>(null)
watch(columnsEl, (element) => {
  if (element && isMobile.value && !isListView.value) {
    element.scrollLeft = columns.findIndex(column => column.status === activeStatus.value) * element.clientWidth
  }
})
watch(activeStatus, () => {
  if (isListView.value && columnsEl.value) columnsEl.value.scrollTop = 0
})
function showColumn(status: TaskStatus) {
  activeStatus.value = status
  const element = columnsEl.value
  element?.scrollTo({ left: columns.findIndex(column => column.status === status) * element.clientWidth, behavior: 'smooth' })
}
function columnScrolled() {
  const element = columnsEl.value
  if (!element || !isMobile.value || isListView.value || !element.clientWidth) return
  activeStatus.value = columns[Math.round(element.scrollLeft / element.clientWidth)]?.status ?? activeStatus.value
}
const manualStatusOptions = columns.map(column => ({ label: column.label, value: column.status }))
const priorityOptions: Array<{ label: string; value: TaskPriority }> = [
  { label: 'Low', value: 'low' },
  { label: 'Normal', value: 'normal' },
  { label: 'High', value: 'high' },
  { label: 'Urgent', value: 'urgent' },
]
const labelColors = ['neutral', 'primary', 'info', 'success', 'warning', 'error'] as const
const labelColorOptions = [...labelColors]
const members = computed(() => membersQ.data.value?.members ?? [])
// Anyone active can own a task: people first, then agents that are not paused.
const assigneeOptions = computed(() => {
  const people = members.value
    .filter(member => member.user.kind !== 'agent')
    .map(member => ({ label: member.nickname || member.user.displayName, value: member.user.id as string | null, icon: 'i-ph-user' }))
  const activeAgents = agents.value
    .filter(agent => agent.status === 'active')
    .map(agent => ({ label: agent.displayName, value: agent.id as string | null, icon: 'i-ph-robot' }))
  return [
    { label: 'Unassigned', value: null as string | null },
    ...(people.length ? [{ type: 'label' as const, label: 'People' }, ...people] : []),
    ...(activeAgents.length ? [{ type: 'label' as const, label: 'Agents' }, ...activeAgents] : []),
  ]
})
const channelOptions = computed(() => [
  { label: 'Task discussion (default)', value: null },
  ...channels.value.map(channel => ({ label: `# ${channel.name}`, value: channel.id })),
])
const boardOptions = computed(() => allBoards.value.filter(board => !board.archivedAt).map(board => ({ label: board.name, value: board.id })))
/** A Project is for agent work in a repository; most Tasks have none and follow Server Role. */
const projectOptions = computed(() => [
  { label: 'No Project', value: null as string | null },
  ...(projectsQ.data.value?.projects ?? []).filter(project => !project.archivedAt).map(project => ({ label: project.name, value: project.id as string | null })),
])

type TaskForm = {
  title: string
  description: string
  priority: TaskPriority
  dueAt: string
  projectId: string | null
  environmentId: string | null
  assigneeId: string | null
  channelId: string | null
  labelIds: string[]
  dependencyIds: string[]
}

const newTaskParent = shallowRef<TaskRelationDTO | null>(null)
const newTask = reactive<TaskForm & { parentTaskId: string | null }>({ parentTaskId: null, title: '', description: '', priority: 'normal', dueAt: '', assigneeId: null, projectId: null, environmentId: null, channelId: null, labelIds: [], dependencyIds: [] })
// A project with one connected repository fills it in for a new task; the person can still change it.
watch(() => newTask.projectId, async (projectId) => {
  if (!projectId || newTask.environmentId) return
  try {
    const { repositories } = await api<{ repositories: { environmentId: string | null }[] }>(`/api/projects/${projectId}`)
    const linked = [...new Set(repositories.map(repository => repository.environmentId).filter(Boolean))]
    if (linked.length === 1 && newTask.projectId === projectId && !newTask.environmentId && environmentOptions.value.some(option => option.value === linked[0])) newTask.environmentId = linked[0]!
  } catch { /* The field stays as chosen. */ }
})
const editTask = reactive<TaskForm & { boardId: string; status: TaskStatus }>({
  title: '', description: '', priority: 'normal', dueAt: '', assigneeId: null, projectId: null, environmentId: null, channelId: null, labelIds: [], dependencyIds: [], boardId: '', status: 'backlog',
})
const boardName = ref('')
const editingBoardId = ref<string | null>(null)
const labelName = ref('')
const labelColor = ref<(typeof labelColors)[number]>('neutral')
const editingLabelId = ref<string | null>(null)
const checklistTitle = ref('')
const fileInput = useTemplateRef<HTMLInputElement>('fileInput')

function fillEditTask(task: TaskDetailDTO | null) {
  if (!task) return
  Object.assign(editTask, taskEditFields(task))
}
watch(selectedTask, (task, previous) => {
  // A live refresh updates what this person has not touched and keeps what they have.
  if (previous && task && task.id === previous.id && hasTaskEdits(previous)) {
    Object.assign(editTask, refreshedTaskEdit(editTask, taskEditFields(previous), taskEditFields(task)))
    return
  }
  fillEditTask(task)
}, { immediate: true })

/** Field edits wait for the save bar; checklist, files, and discussion save as they happen. */
function hasTaskEdits(task: TaskDetailDTO | null) {
  if (!task || task.archivedAt) return false
  return Object.keys(changedTaskFields(editTask, taskEditFields(task))).length > 0
}
const taskDirty = computed(() => hasTaskEdits(selectedTask.value))
const dependencyChoices = computed(() => allBoards.value
  .find(board => board.id === editTask.boardId)?.tasks
  .filter(task => task.id !== selectedTask.value?.id && !task.archivedAt) ?? [])

function taskLabel(task: Pick<TaskDTO, 'number' | 'title'>) {
  return `#${task.number} ${task.title}`
}

function assignee(id: string | null) {
  if (!id) return null
  const member = members.value.find(item => item.user.id === id)
  if (member) return { name: member.nickname || member.user.displayName, user: member.user }
  const agent = agents.value.find(item => item.id === id)
  return agent ? { name: agent.displayName, user: null } : null
}

function priorityColor(priority: TaskPriority) {
  return priority === 'urgent' ? 'error' : priority === 'high' ? 'warning' : priority === 'low' ? 'neutral' : 'primary'
}

function listStatusItems(task: TaskDTO): DropdownMenuItem[] {
  return [
    { type: 'label', label: 'Move to status' },
    ...manualStatusOptions.map(({ label, value }) => ({
      label,
      icon: value === task.status ? 'i-ph-check' : undefined,
      disabled: value === task.status,
      onSelect: () => void setStatus(task.id, value),
    })),
  ]
}

function toIso(value: string) {
  return value ? new Date(value).toISOString() : null
}

function formatDate(value: string | null) {
  return value ? new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value)) : ''
}

function toggleId(list: string[], id: string, selected: boolean) {
  const index = list.indexOf(id)
  if (selected && index === -1) list.push(id)
  if (!selected && index !== -1) list.splice(index, 1)
}

async function refresh(taskId: string | null = selectedTaskId.value) {
  await qc.invalidateQueries({ queryKey: ['boards'] })
  if (taskId) await qc.invalidateQueries({ queryKey: ['task', taskId] })
}

/**
 * Runs a change, then refreshes lists in the background: the dialog that made
 * the change can close as soon as the server confirms it.
 */
async function mutate(action: () => Promise<unknown>, success?: string) {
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

function openRenameBoard() {
  if (!activeBoard.value) return
  editingBoardId.value = activeBoard.value.id
  boardName.value = activeBoard.value.name
  showBoardForm.value = true
}

async function saveBoard() {
  if (saving.value || !boardName.value.trim()) return
  const editing = editingBoardId.value
  const ok = await mutate(() => api(`/api/boards/${editing}`, { method: 'PATCH', body: { name: boardName.value } }), 'Board renamed')
  if (ok) showBoardForm.value = false
}

async function moveBoard(direction: -1 | 1) {
  const board = activeBoard.value
  if (!board || showArchived.value) return
  const ids = boardOrderAfterMove(allBoards.value, board.id, direction)
  if (!ids) return
  await mutate(() => api(`/api/servers/${serverId.value}/boards/reorder`, { method: 'PATCH', body: { boardIds: ids } }))
}

function askConfirm(title: string, action: () => Promise<void>) {
  confirmTitle.value = title
  confirmAction.value = action
  showConfirm.value = true
}

async function confirmMutation() {
  const action = confirmAction.value
  showConfirm.value = false
  if (action) await action()
  confirmAction.value = null
}

function archiveBoard() {
  const board = activeBoard.value
  if (!board) return
  askConfirm(board.archivedAt ? 'Restore board?' : 'Move board to Trash?', async () => {
    await mutate(() => api(`/api/boards/${board.id}`, { method: 'PATCH', body: { archived: !board.archivedAt } }), board.archivedAt ? 'Board restored' : 'Board moved to Trash')
  })
}

function deleteBoard() {
  const board = activeBoard.value
  if (!board) return
  askConfirm(`Delete ${board.name} and every task?`, async () => {
    const ok = await mutate(() => api(`/api/boards/${board.id}`, { method: 'DELETE' }), 'Board deleted')
    if (ok) selectedBoardId.value = boards.value.find(board => board.id !== activeBoard.value?.id)?.id ?? null
  })
}

function openCreateTask() {
  newTaskParent.value = null
  Object.assign(newTask, { parentTaskId: null, title: '', description: '', priority: 'normal', dueAt: '', assigneeId: null, projectId: null, environmentId: null, channelId: null, labelIds: [], dependencyIds: [] })
  newTask.projectId = String(route.query.project || '') || null
  sourceDraft.value = null
  showTaskForm.value = true
}

/** "Create task" on a chat message opens the board with `?fromMessage=<id>`: the form is prefilled from it. */
const sourceDraft = shallowRef<TaskMessageDraftDTO | null>(null)
watch([() => route.query.create, activeBoard], ([create, board]) => {
  if (create !== '1' || !board || !canAnyProject(Permission.writeTasks)) return
  openCreateTask()
  void navigateTo({ path: BOARD_ROUTE, query: { ...route.query, create: undefined } }, { replace: true })
}, { immediate: true })
watch(() => route.query.fromMessage, async (messageId) => {
  if (typeof messageId !== 'string' || !messageId) return
  try {
    const { draft } = await api<{ draft: TaskMessageDraftDTO }>(`/api/messages/${messageId}/task-draft`)
    openCreateTask()
    Object.assign(newTask, { title: draft.title, description: draft.description })
    sourceDraft.value = draft
  }
  catch (error) { toast.add({ title: errorMessage(error), color: 'error' }) }
  finally { void navigateTo({ path: BOARD_ROUTE, query: { ...route.query, fromMessage: undefined } }, { replace: true }) }
}, { immediate: true })

function changeNewTaskBoard(value: string | number | undefined) {
  if (!value || value === activeBoard.value?.id) return
  // Labels and dependencies belong to a board.
  newTask.labelIds = []; newTask.dependencyIds = []
  selectedBoardId.value = String(value)
}

async function createTask(runAfter = false) {
  if (!activeBoard.value || !newTask.title.trim()) return
  const boardId = newTaskParent.value?.boardId ?? activeBoard.value.id
  let created: TaskDetailDTO | undefined
  const ok = await mutate(async () => {
    const res = await api<{ task: TaskDetailDTO }>(`/api/boards/${boardId}/tasks`, {
      method: 'POST',
      body: { ...newTask, dueAt: toIso(newTask.dueAt), sourceMessageId: sourceDraft.value?.messageId },
    })
    created = res.task
    if (sourceDraft.value) void qc.invalidateQueries({ queryKey: ['task-links'] })
    const { checklist: _checklist, attachments: _attachments, ...task } = res.task
    qc.setQueriesData<{ boards: TaskBoardDTO[] }>({ queryKey: ['boards', serverId.value, false] }, old => old
      ? { boards: old.boards.map(board => board.id === boardId ? { ...board, tasks: [task, ...board.tasks] } : board) }
      : old)
  }, 'Task created')
  if (ok) {
    showTaskForm.value = false
    if (created && newTask.parentTaskId && !runAfter) selectedTaskId.value = created.id
    if (runAfter && created) await runTask(created)
  }
}

function createSubtask() {
  const parent = selectedTask.value
  if (!parent || taskDirty.value) return
  openCreateTask()
  newTaskParent.value = parent
  Object.assign(newTask, { parentTaskId: parent.id, projectId: parent.projectId ?? null })
}

function openTask(task: TaskDTO) {
  selectedTaskId.value = task.id
}

async function saveTask() {
  const task = selectedTask.value
  if (!task) return
  const key = selectedTaskId.value
  await mutate(async () => {
    // Only what this person changed: an old status or board in the form must not be written back.
    const changes = changedTaskFields(editTask, taskEditFields(task))
    const res = await api<{ task: TaskDetailDTO }>(`/api/tasks/${task.id}`, {
      method: 'PATCH',
      body: { ...changes, ...(changes.dueAt === undefined ? {} : { dueAt: toIso(changes.dueAt) }) },
    })
    // The saved task comes back with the response, so the save bar clears at once.
    qc.setQueryData(['task', key], { task: res.task })
    fillEditTask(res.task)
  }, 'Task saved')
}

function changeEditBoard(value: string | number | undefined) {
  if (value === undefined || String(value) === editTask.boardId) return
  editTask.boardId = String(value)
  editTask.labelIds.splice(0)
  editTask.dependencyIds.splice(0)
}

async function setStatus(taskId: string, status: TaskStatus, position?: number) {
  await mutate(() => api(`/api/tasks/${taskId}`, { method: 'PATCH', body: { status, ...(position === undefined ? {} : { position }) } }))
}

async function dropTask(status: TaskStatus, beforeTaskId: string | null = null) {
  const taskId = draggedTaskId.value
  draggedTaskId.value = null
  const task = allBoards.value.flatMap(board => board.tasks).find(item => item.id === taskId)
  if (!taskId || !task || showArchived.value || !can(Permission.writeTasks, task.projectId)) return
  await mutate(() => api(`/api/boards/${activeBoard.value!.id}/tasks/reorder`, {
    method: 'PATCH',
    body: { taskId, status, beforeTaskId: beforeTaskId === taskId ? null : beforeTaskId },
  }))
}

function archiveTask() {
  const task = selectedTask.value
  if (!task) return
  askConfirm(task.archivedAt ? 'Restore task?' : 'Move task to Trash?', async () => {
    const ok = await mutate(() => api(`/api/tasks/${task.id}`, { method: 'PATCH', body: { archived: !task.archivedAt } }), task.archivedAt ? 'Task restored' : 'Task moved to Trash')
    if (ok) selectedTaskId.value = null
  })
}

function deleteTask() {
  const task = selectedTask.value
  if (!task) return
  askConfirm(`Delete ${task.title}? Subtasks will be kept and detached.`, async () => {
    const ok = await mutate(() => api(`/api/tasks/${task.id}`, { method: 'DELETE' }), 'Task deleted')
    if (ok) selectedTaskId.value = null
  })
}

function openLabels() {
  editingLabelId.value = null
  labelName.value = ''
  labelColor.value = 'neutral'
  showLabels.value = true
}

function editLabel(label: TaskLabelDTO) {
  editingLabelId.value = label.id
  labelName.value = label.name
  labelColor.value = label.color as (typeof labelColors)[number]
}

async function saveLabel() {
  if (!activeBoard.value || !labelName.value.trim()) return
  const id = editingLabelId.value
  const ok = await mutate(() => id
    ? api(`/api/task-labels/${id}`, { method: 'PATCH', body: { name: labelName.value, color: labelColor.value } })
    : api(`/api/boards/${activeBoard.value!.id}/labels`, { method: 'POST', body: { name: labelName.value, color: labelColor.value } }), id ? 'Label saved' : 'Label created')
  if (ok) {
    editingLabelId.value = null
    labelName.value = ''
    labelColor.value = 'neutral'
  }
}

async function deleteLabel(id: string) {
  await mutate(() => api(`/api/task-labels/${id}`, { method: 'DELETE' }), 'Label deleted')
}

async function addChecklistItem() {
  const task = selectedTask.value
  if (!task || !checklistTitle.value.trim()) return
  const title = checklistTitle.value
  checklistTitle.value = ''
  await mutate(() => api(`/api/tasks/${task.id}/checklist`, { method: 'POST', body: { title } }))
}

async function updateChecklistItem(id: string, completed: boolean) {
  await mutate(() => api(`/api/task-checklist/${id}`, { method: 'PATCH', body: { completed } }))
}

async function deleteChecklistItem(id: string) {
  await mutate(() => api(`/api/task-checklist/${id}`, { method: 'DELETE' }))
}

/** Picking a file attaches it right away. */
// A recording: marked on this device, and only Send reaches the Server.
const limits = useQuery({ queryKey: computed(() => ['recording-limits', serverId.value]), queryFn: () => api<{ limits: RecordingLimitsDTO }>(`/api/servers/${serverId.value}/recording-limits`), enabled: computed(() => Boolean(serverId.value)) })
const recordingFile = shallowRef<File | null>(null)
const recordingTaskId = ref<string | null>(null)
function chooseRecording(event: Event, taskId: string) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  const max = limits.data.value?.limits.maxUploadBytes
  if (max && file.size > max) {
    toast.add({ title: `That file is over ${Math.floor(max / (1024 * 1024))} MB. Trim the recording and try again.`, color: 'error' })
    return
  }
  recordingTaskId.value = taskId
  recordingFile.value = file
}
async function recordingSent(taskId: string) {
  recordingFile.value = null
  await qc.invalidateQueries({ queryKey: ['boards'] })
  await qc.invalidateQueries({ queryKey: ['task'] })
  selectedTaskId.value = taskId
  toast.add({ title: 'Task ready', description: 'Ask your agent to look at it, or start a Run from here.', color: 'success', actions: [{ label: 'Connect your agent', onClick: () => { void navigateTo('/settings?section=agent') } }] })
}
const taskFrames = computed(() => selectedTask.value?.attachments.filter(attachment => attachment.role === 'frame') ?? [])
const taskPanelWidth = useSafeLocalStorage<number>('zugoid:task-panel-width', 580, { initOnMounted: true, writeDefaults: false })
watchEffect(() => {
  if (import.meta.client) document.documentElement.style.setProperty('--task-panel-w', `${taskPanelWidth.value}px`)
})
const taskTab = ref<'overview' | 'discussion' | 'files' | 'agent'>('overview')
watch(selectedTaskId, () => { taskTab.value = 'overview' })
const showAgentTab = computed(() => Boolean(
  selectedTask.value
  && (
    (can(Permission.executeTasks, selectedTask.value.projectId) && can(Permission.useAgents, selectedTask.value.projectId))
    || selectedTask.value.environmentId
    || selectedTask.value.factoryState
    || selectedTask.value.resultSummary
    || selectedTask.value.resultDetails
    || dependencyChoices.value.length
  ),
))
const taskTabs = computed(() => [
  { label: 'Overview', value: 'overview' as const },
  { label: 'Discussion', value: 'discussion' as const },
  { label: 'Files', value: 'files' as const, count: taskFiles.value.length || 0 },
  ...(showAgentTab.value ? [{ label: 'Agent', value: 'agent' as const }] : []),
])
async function copyTaskLink(task: TaskDetailDTO) {
  try {
    await navigator.clipboard.writeText(`${window.location.origin}/tasks/${encodeURIComponent(task.id)}`)
    toast.add({ title: 'Link copied' })
  }
  catch {
    toast.add({ title: 'Could not copy link', color: 'error' })
  }
}
const taskPanelMenu = computed<DropdownMenuItem[][]>(() => {
  const task = selectedTask.value
  if (!task) return []
  const primary: DropdownMenuItem[] = [
    { label: 'Open task page', icon: 'i-ph-arrow-square-out', onSelect: () => void navigateTo(`/tasks/${encodeURIComponent(task.id)}`) },
    { label: 'Copy link', icon: 'i-ph-link', onSelect: () => void copyTaskLink(task) },
    { label: 'Save for later', icon: 'i-ph-bookmark-simple', onSelect: () => void saveForLater({ kind: 'task', id: task.id }) },
  ]
  const groups: DropdownMenuItem[][] = [primary]
  if (can(Permission.manageTasks)) {
    groups.push([
      { label: task.archivedAt ? 'Restore task' : 'Move to Trash', icon: task.archivedAt ? 'i-ph-arrow-counter-clockwise' : 'i-ph-trash', onSelect: archiveTask },
      { label: 'Delete permanently', icon: 'i-ph-x-circle', color: 'error', onSelect: deleteTask },
    ])
  }
  return groups
})
const taskRecording = computed(() => selectedTask.value?.attachments.find(attachment => attachment.role === 'recording') ?? null)
const taskVideo = computed(() => taskRecording.value?.contentType.startsWith('video/') ? taskRecording.value : null)
// The frames carry the box and the words, so the cover comes first; a screenshot not yet marked shows itself.
const taskPictures = computed(() => {
  const cover = taskFrames.value.find(frame => frame.id === selectedTask.value?.coverAttachmentId)
  const frames = cover ? [cover, ...taskFrames.value.filter(frame => frame !== cover)] : taskFrames.value
  return frames.length || taskVideo.value || !taskRecording.value ? frames : [taskRecording.value]
})
const taskFiles = computed(() => selectedTask.value?.attachments.filter(attachment => attachment.role !== 'frame') ?? [])
const recordingClips = (attachment: TaskAttachmentDTO) => (attachment.marks as { clips?: RecordingClip[] } | null)?.clips ?? []
async function setCover(attachmentId: string | null) {
  const task = selectedTask.value
  if (!task) return
  await mutate(() => api(`/api/tasks/${task.id}`, { method: 'PATCH', body: { coverAttachmentId: attachmentId } }), attachmentId ? 'Cover set' : 'Cover removed')
}

async function uploadAttachment(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  const task = selectedTask.value
  input.value = ''
  if (!task || !file) return
  const form = new FormData()
  form.append('file', file)
  await mutate(() => api(`/api/tasks/${task.id}/attachments`, { method: 'POST', body: form }), 'File attached')
}

async function deleteAttachment(id: string) {
  await mutate(() => api(`/api/task-attachments/${id}`, { method: 'DELETE' }), 'Attachment deleted')
}

const boardMenu = computed(() => [[
  { label: 'Rename', icon: 'i-ph-pencil-simple', onSelect: openRenameBoard },
  { label: 'Labels', icon: 'i-ph-tag', onSelect: openLabels },
  { label: 'Move up', icon: 'i-ph-arrow-up', disabled: showArchived.value || !activeBoard.value || !boardOrderAfterMove(allBoards.value, activeBoard.value.id, -1), onSelect: () => moveBoard(-1) },
  { label: 'Move down', icon: 'i-ph-arrow-down', disabled: showArchived.value || !activeBoard.value || !boardOrderAfterMove(allBoards.value, activeBoard.value.id, 1), onSelect: () => moveBoard(1) },
], [
  { label: activeBoard.value?.archivedAt ? 'Restore' : 'Move to Trash', icon: activeBoard.value?.archivedAt ? 'i-ph-arrow-counter-clockwise' : 'i-ph-trash', onSelect: archiveBoard },
  { label: 'Delete permanently', icon: 'i-ph-x-circle', color: 'error' as const, onSelect: deleteBoard },
]])
const taskSwipe = useSwipeToClose(() => { selectedTaskId.value = null })
const { saveForLater } = useSavedItems()
const { setPeek } = useRightPanelContext()
watchEffect(() => {
  const task = selectedTask.value
  if (task) {
    setPeek({
      kind: 'task',
      title: `#${task.number} ${task.title}`,
      subtitle: `${activeBoard.value?.name || 'Tasks'} · ${task.status}`,
      path: route.fullPath,
      summary: task.description?.slice(0, 240) || undefined,
    })
  }
  else if (activeBoard.value) {
    setPeek({
      kind: 'task',
      title: activeBoard.value.name,
      subtitle: 'Task board',
      path: route.fullPath,
      summary: `${activeBoard.value.tasks.length} tasks on this board.`,
    })
  }
  else {
    setPeek(null)
  }
})
onBeforeUnmount(() => setPeek(null))

</script>

<template>
  <div class="flex h-full min-h-0 min-w-0 flex-col">
    <main class="flex-1 min-w-0 min-h-0 flex flex-col">
      <LayoutPageHeader icon="i-ph-kanban" :crumbs="boardCrumbs" :loading="boardsQ.isPending.value">
        <template #meta>
          <UBadge v-if="showArchived" label="Trash" color="neutral" variant="subtle" size="sm" />
        </template>
        <template #actions>
          <UDropdownMenu v-if="activeBoard && can(Permission.manageTasks)" :items="boardMenu">
            <UButton color="neutral" variant="ghost" icon="i-ph-dots-three" aria-label="Board actions" />
          </UDropdownMenu>
          <UButton v-if="!showArchived && activeBoard && (can(Permission.writeTasks) || (route.query.project && can(Permission.writeTasks, String(route.query.project))))" icon="i-ph-plus" :label="isMobile ? undefined : 'Task'" aria-label="New task" @click="openCreateTask" />
        </template>
      </LayoutPageHeader>

      <LayoutViewToolbar v-if="activeBoard" v-model="boardView" :items="boardViews" label="Task view">
        <template #actions>
          <UPopover v-if="isListView" :content="{ align: 'end' }">
            <UButton color="neutral" variant="ghost" size="sm" icon="i-ph-columns" :label="isMobile ? undefined : 'Properties'" aria-label="Properties" />
            <template #content>
              <div class="w-64 p-2">
                <p class="px-2 pb-1 text-xs font-medium text-muted">Shown in this view</p>
                <ul>
                  <li v-for="property in listProperties" :key="property.key" class="flex items-center gap-2 rounded-md px-2 py-1.5 hover:bg-elevated">
                    <UIcon :name="property.icon" class="size-4 shrink-0 text-dimmed" />
                    <span class="min-w-0 flex-1 truncate text-sm">{{ property.label }}</span>
                    <USwitch size="xs" :model-value="shownListPropertySet.has(property.key)" :aria-label="`Show ${property.label.toLowerCase()}`" @update:model-value="setListProperty(property.key, Boolean($event))" />
                  </li>
                </ul>
              </div>
            </template>
          </UPopover>
          <UInput v-model="taskSearch" size="sm" icon="i-ph-magnifying-glass" placeholder="Search" aria-label="Search tasks" class="w-28 sm:w-44" />
        </template>
      </LayoutViewToolbar>
      <LayoutSkeleton v-if="boardsQ.isPending.value" variant="board" />
      <LayoutLoadError v-else-if="boardsQ.error.value" message="Task boards did not load." :retry="boardsQ.refetch" />
      <LayoutEmptyState v-else-if="!activeBoard && showArchived" icon="i-ph-trash" title="Trash is empty" description="Boards and tasks you move to Trash show up here." />
      <LayoutEmptyState v-else-if="!activeBoard" icon="i-ph-kanban" title="No boards yet" description="A board collects the tasks for one team or project, in columns from to-do to done.">
        <UButton v-if="can(Permission.manageTasks)" icon="i-ph-plus" label="Create first board" @click="nav.openCreateBoard()" />
      </LayoutEmptyState>
      <div v-else class="flex-1 min-h-0" :class="isMobile || isListView ? 'flex flex-col overflow-hidden' : 'overflow-auto p-4'">
        <div v-if="activeBoard.name === SHOTS_BOARD_NAME && !activeBoard.tasks.length && !showArchived" class="mb-3 max-w-md rounded-lg border border-default p-4 text-sm" :class="(isMobile || isListView) && 'mx-4 mt-4'">
          <p class="font-medium text-highlighted">Share a recording from your iPhone</p>
          <p class="mt-1 text-muted">Add the Shortcut once. Anything you share from Photos then lands here, ready to mark.</p>
          <UButton class="mt-3" to="/settings?section=shortcut" label="Add the iPhone Shortcut" icon="i-ph-device-mobile" size="sm" />
        </div>
        <div v-if="isListView" class="shrink-0 border-b border-default">
          <LayoutEdgeTabs v-model="activeStatus" :items="statusTabs" label="Task status" class="h-10" />
        </div>
        <div v-else-if="isMobile" class="shrink-0 border-b border-default">
          <LayoutEdgeTabs :model-value="activeStatus" :items="statusTabs" label="Column" class="h-10" @update:model-value="showColumn" />
        </div>
        <div
          :key="isListView ? 'list' : 'board'"
          ref="columnsEl"
          :class="isListView ? 'min-h-0 flex-1 overflow-y-auto' : isMobile
            ? 'flex min-h-0 flex-1 snap-x snap-mandatory overflow-x-auto overflow-y-hidden [scrollbar-width:none]'
            : 'grid grid-flow-col auto-cols-[minmax(260px,1fr)] gap-3 min-w-max h-full items-start'"
          @scroll.passive="columnScrolled"
        >
          <section
            v-for="column in visibleColumns"
            :key="column.status"
            :data-column="column.status"
            :aria-label="isListView ? `${column.label} tasks` : undefined"
            :class="isListView ? 'min-w-0' : isMobile ? 'h-full w-full shrink-0 snap-start overflow-y-auto px-4 pb-4' : 'w-[280px] rounded-xl bg-muted p-2'"
            @dragover.prevent
            @drop="dropTask(column.status)"
          >
            <div v-if="!isListView && !isMobile" class="h-8 px-1 flex items-center gap-2 text-xs font-semibold text-muted">
              <span>{{ column.label }}</span><span>{{ column.tasks.length }}</span>
            </div>
            <div v-if="isListView && !column.tasks.length" class="flex items-center gap-2 px-4 py-6 text-sm text-muted">
              <p>{{ taskSearch.trim() ? 'No matching tasks in this status.' : 'No tasks in this status.' }}</p>
              <UButton v-if="taskSearch.trim()" label="Clear search" color="neutral" variant="link" size="sm" @click="taskSearch = ''" />
            </div>
            <div :class="isListView ? 'divide-y divide-default' : 'space-y-2 min-h-10'">
              <article
                v-for="task in column.tasks"
                :key="task.id"
                class="cursor-pointer"
                :class="isListView ? 'flex min-h-11 items-center gap-2 px-4 py-1.5 hover:bg-elevated/60 focus-within:bg-elevated/60 sm:gap-3' : 'df-panel rounded-lg p-3 space-y-2'"
                :draggable="!showArchived && can(Permission.writeTasks, task.projectId)"
                @dragstart="draggedTaskId = task.id"
                @dragend="draggedTaskId = null"
                @dragover.prevent
                @drop.stop="dropTask(column.status, task.id)"
                @click="openTask(task)"
              >
                <template v-if="isListView">
                  <div class="flex min-w-0 flex-1 flex-col gap-y-1 sm:flex-row sm:items-center sm:gap-x-4">
                    <button type="button" class="min-w-0 flex-1 cursor-pointer truncate rounded-sm py-1 text-start text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2" :aria-label="taskLabel(task)" :title="task.title">
                      <span class="mr-1 text-muted tabular-nums">#{{ task.number }}</span>{{ task.title }}
                    </button>
                    <div
                      v-if="(shownListPropertySet.has('dueDate') && task.dueAt)
                        || (shownListPropertySet.has('priority') && task.priority !== 'normal')
                        || (shownListPropertySet.has('labels') && task.labels.length)
                        || (shownListPropertySet.has('parentTask') && task.parentTaskId)"
                      class="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted sm:max-w-[55%] sm:flex-nowrap sm:gap-x-3"
                    >
                      <UBadge v-if="shownListPropertySet.has('priority') && task.priority !== 'normal'" :color="priorityColor(task.priority)" variant="subtle" size="xs" class="shrink-0">{{ task.priority }}</UBadge>
                      <time v-if="shownListPropertySet.has('dueDate') && task.dueAt" :datetime="task.dueAt" :title="formatDate(task.dueAt)" class="truncate">
                        {{ formatDate(task.dueAt) }}
                      </time>
                      <span v-if="shownListPropertySet.has('labels') && task.labels.length" class="truncate" :title="task.labels.map(label => label.name).join(', ')">
                        {{ task.labels.map(label => label.name).join(', ') }}
                      </span>
                      <span v-if="shownListPropertySet.has('parentTask') && task.parentTaskId" class="truncate" :title="tasksById.get(task.parentTaskId)?.title || 'Archived task'">
                        {{ tasksById.get(task.parentTaskId)?.title || 'Archived task' }}
                      </span>
                    </div>
                  </div>
                  <UTooltip v-if="assignee(task.assigneeId)" :text="assignee(task.assigneeId)?.name">
                    <span class="flex min-w-0 max-w-36 shrink-0 items-center gap-1.5 text-xs text-muted">
                      <span class="flex shrink-0 items-center" aria-hidden="true">
                        <UserAvatar v-if="assignee(task.assigneeId)?.user" :user="assignee(task.assigneeId)!.user!" size="2xs" />
                        <UIcon v-else name="i-ph-robot" class="size-4" />
                      </span>
                      <span :class="shownListPropertySet.has('assigneeName') ? 'max-w-16 truncate sm:max-w-28' : 'sr-only'">{{ assignee(task.assigneeId)?.name }}</span>
                    </span>
                  </UTooltip>
                  <UDropdownMenu v-if="!showArchived && can(Permission.writeTasks, task.projectId)" :items="listStatusItems(task)" :content="{ align: 'end' }">
                    <UButton color="neutral" variant="ghost" size="xs" icon="i-ph-dots-three" class="size-8 shrink-0 justify-center" :aria-label="`Change status of task #${task.number}`" @click.stop />
                  </UDropdownMenu>
                </template>
                <img v-if="!isListView && task.coverAttachmentId" :src="serverUrl(`/api/task-files/${task.coverAttachmentId}`)" alt="" loading="lazy" draggable="false" class="-mx-3 -mt-3 mb-2 max-h-40 w-[calc(100%+1.5rem)] max-w-none rounded-t-lg object-cover object-top">
                <div v-if="!isListView" class="space-y-2">
                  <div class="space-y-2">
                    <div class="flex items-start gap-2">
                      <button type="button" class="min-w-0 flex-1 cursor-pointer rounded-sm text-start text-sm font-medium wrap-anywhere focus-visible:outline-2 focus-visible:outline-offset-2">
                        <span class="mr-1 text-muted">#{{ task.number }}</span>{{ task.title }}
                      </button>
                      <UBadge v-if="task.priority !== 'normal'" :color="priorityColor(task.priority)" variant="subtle" size="xs">{{ task.priority }}</UBadge>
                    </div>
                    <p v-if="task.parentTaskId" class="text-xs text-muted">Subtask of {{ tasksById.get(task.parentTaskId)?.title || 'archived task' }}</p>
                    <p v-if="task.subtaskTotal" class="text-xs text-muted">Subtasks {{ task.subtaskCompleted }}/{{ task.subtaskTotal }} done</p>
                    <p v-if="task.description" class="line-clamp-3 text-xs text-muted">{{ task.description }}</p>
                    <div v-if="task.labels.length" class="flex flex-wrap gap-1">
                      <UBadge v-for="label in task.labels" :key="label.id" :color="label.color as 'neutral'" variant="subtle" size="xs">{{ label.name }}</UBadge>
                    </div>
                  </div>
                  <div class="space-y-2">
                    <div class="min-w-0 space-y-1">
                      <div class="flex items-center gap-2 text-[11px] text-muted">
                        <span v-if="assignee(task.assigneeId)" class="flex min-w-0 items-center gap-1.5">
                          <UserAvatar v-if="assignee(task.assigneeId)?.user" :user="assignee(task.assigneeId)!.user!" size="3xs" />
                          <UIcon v-else name="i-ph-robot" class="size-3.5" />
                          <span class="truncate">{{ assignee(task.assigneeId)?.name }}</span>
                        </span>
                        <span v-else class="text-dimmed">Unassigned</span>
                        <span v-if="task.checklistTotal" class="ml-auto">{{ task.checklistCompleted }}/{{ task.checklistTotal }}</span>
                        <UIcon v-if="task.attachmentCount" name="i-ph-paperclip" class="size-3.5" />
                      </div>
                      <div v-if="task.dueAt" class="text-[11px] text-muted">{{ formatDate(task.dueAt) }}</div>
                    </div>
                    <div v-if="!showArchived && can(Permission.writeTasks, task.projectId)" class="flex shrink-0 justify-end pt-1" @click.stop>
                      <USelect
                        :model-value="task.status"
                        :items="manualStatusOptions"
                        :aria-label="`Status of task #${task.number}`"
                        size="xs"
                        class="w-28"
                        @update:model-value="value => setStatus(task.id, value as TaskStatus)"
                      />
                    </div>
                  </div>
                  <div v-if="task.lastError || task.factoryState || task.resultSummary" class="min-w-0 space-y-2">
                    <UAlert v-if="task.lastError" color="error" :description="task.lastError" />
                    <p v-if="task.factoryState" class="text-xs text-muted">Code: {{ factoryStateLabel(task.factoryState) }}</p>
                    <div v-if="task.resultSummary" class="text-xs border-t border-default pt-2 line-clamp-3">{{ task.resultSummary }}</div>
                  </div>
                </div>
              </article>
            </div>
          </section>
        </div>
      </div>
    </main>

    <UModal v-model:open="showBoardForm" title="Rename board">
      <template #body>
        <UFormField label="Name"><UInput v-model="boardName" autofocus class="w-full" @keyup.enter="saveBoard" /></UFormField>
      </template>
      <template #footer>
        <UButton color="neutral" variant="ghost" label="Cancel" @click="showBoardForm = false" />
        <UButton label="Save" :loading="saving" :disabled="!boardName.trim()" @click="saveBoard" />
      </template>
    </UModal>

    <UModal v-model:open="showLabels" title="Labels">
      <template #body>
        <div class="space-y-4">
          <div class="flex gap-2">
            <UInput v-model="labelName" placeholder="Label" class="flex-1" @keyup.enter="saveLabel" />
            <USelect v-model="labelColor" :items="labelColorOptions" class="w-32" />
            <UButton :label="editingLabelId ? 'Save' : 'Add'" :loading="saving" :disabled="!labelName.trim()" @click="saveLabel" />
          </div>
          <div class="divide-y divide-default">
            <div v-for="label in activeBoard?.labels ?? []" :key="label.id" class="py-2 flex items-center gap-2">
              <UBadge :color="label.color as 'neutral'" variant="subtle">{{ label.name }}</UBadge>
              <UButton class="ml-auto" color="neutral" variant="ghost" icon="i-ph-pencil-simple" aria-label="Edit label" @click="editLabel(label)" />
              <UButton color="error" variant="ghost" icon="i-ph-trash" aria-label="Delete label" @click="deleteLabel(label.id)" />
            </div>
          </div>
        </div>
      </template>
    </UModal>

    <USlideover
      :open="Boolean(selectedTaskId)"
      :title="selectedTask ? taskLabel(selectedTask) : 'Task'"
      :ui="{
        content: isMobile
          ? 'w-full max-w-none sm:max-w-none divide-y-0'
          : 'w-[var(--task-panel-w,580px)] max-w-[94vw] sm:max-w-[94vw] min-w-[400px] divide-y-0',
        header: 'sr-only',
        body: 'relative flex min-h-0 flex-1 flex-col overflow-hidden p-0 sm:p-0',
      }"
      @update:open="value => { if (!value) selectedTaskId = null }"
    >
      <template #body>
        <LayoutResizeHandle
          v-if="!isMobile"
          v-model="taskPanelWidth"
          :min="400"
          :max="1280"
          side="start"
          label="Resize task panel"
        />

        <div class="flex min-h-0 flex-1 flex-col" v-on="taskSwipe">
          <header class="flex h-11 w-full shrink-0 items-center gap-2 px-4">
            <span v-if="selectedTask" class="font-mono text-xs font-medium text-muted">#{{ selectedTask.number }}</span>
            <span v-if="selectedTask && taskPlace.length" class="truncate text-xs text-dimmed">/ {{ taskPlace.map(crumb => crumb.label).join(' / ') }}</span>
            <div class="ms-auto flex items-center gap-0.5">
              <UTooltip v-if="selectedTask" text="Open task page">
                <UButton
                  :to="`/tasks/${encodeURIComponent(selectedTask.id)}`"
                  icon="i-ph-arrow-square-out"
                  size="xs"
                  color="neutral"
                  variant="ghost"
                  aria-label="Open task page"
                />
              </UTooltip>
              <UTooltip v-if="selectedTask" text="Save for later">
                <UButton
                  icon="i-ph-bookmark-simple"
                  size="xs"
                  color="neutral"
                  variant="ghost"
                  aria-label="Save for later"
                  @click="saveForLater({ kind: 'task', id: selectedTask.id })"
                />
              </UTooltip>
              <UDropdownMenu v-if="selectedTask && taskPanelMenu.length" :items="taskPanelMenu">
                <UButton icon="i-ph-dots-three" size="xs" color="neutral" variant="ghost" aria-label="Task actions" />
              </UDropdownMenu>
              <UButton icon="i-ph-x" size="xs" color="neutral" variant="ghost" aria-label="Close panel" @click="selectedTaskId = null" />
            </div>
          </header>

          <nav v-if="selectedTask" aria-label="Task sections" class="flex shrink-0 items-center gap-1 border-b border-default px-4">
            <button
              v-for="tab in taskTabs"
              :key="tab.value"
              type="button"
              class="relative inline-flex shrink-0 items-center gap-1.5 px-2.5 py-2 text-xs font-medium transition-colors"
              :class="taskTab === tab.value ? 'text-highlighted after:absolute after:inset-x-0 after:bottom-0 after:h-[2px] after:bg-inverted' : 'text-muted hover:text-default'"
              @click="taskTab = tab.value"
            >
              <span>{{ tab.label }}</span>
              <span v-if="'count' in tab && tab.count" class="rounded bg-elevated px-1 text-[10px] tabular-nums text-muted">{{ tab.count }}</span>
            </button>
          </nav>

          <section
            v-if="selectedTask && (taskTab === 'overview' || taskTab === 'agent') && can(Permission.executeTasks, selectedTask.projectId) && can(Permission.useAgents, selectedTask.projectId)"
            class="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-default px-4 py-2"
            aria-label="Agent task execution"
          >
            <UButton
              label="Run assigned agent"
              icon="i-ph-play"
              size="xs"
              color="primary"
              variant="soft"
              :loading="startingRun"
              :disabled="Boolean(taskRunProblem)"
              :aria-describedby="taskRunProblem ? 'task-run-problem' : undefined"
              @click="runSelectedTask"
            />
            <p v-if="taskRunProblem" id="task-run-problem" class="text-xs text-muted" role="status">{{ taskRunProblem }}</p>
            <p v-else class="text-xs text-muted">Assignment does not start a run.</p>
            <div v-if="taskRunFix" class="flex flex-wrap gap-2">
              <UButton v-if="taskRunFix.grant" label="Give Developer access here" size="xs" :loading="granting" @click="grantProjectWork(taskRunFix.grant)" />
              <UButton :to="taskRunFix.to" :label="taskRunFix.label" color="neutral" variant="outline" size="xs" />
            </div>
            <p v-if="!selectedTask.channelId" class="basis-full text-xs text-muted">The agent posts its report in the task’s discussion. A separate report channel is optional.</p>
          </section>

          <div v-if="taskQ.isPending.value" class="p-4"><LayoutSkeleton variant="form" /></div>
          <div v-else-if="taskQ.error.value" class="p-4"><LayoutLoadError message="This task did not load." :retry="taskQ.refetch" /></div>

          <!-- TAB: DISCUSSION (full-height chat, never inline!) -->
          <div v-else-if="selectedTask && taskTab === 'discussion'" class="flex min-h-0 flex-1 flex-col">
            <TasksDiscussion
              :can-create="can(Permission.writeTasks, selectedTask.projectId)"
              :task-id="selectedTask.id"
              :channel-id="selectedTask.discussionChannelId"
              :server-id="serverId"
              :members="members"
              full-height
            />
          </div>

          <!-- TAB: FILES & RECORDINGS -->
          <div v-else-if="selectedTask && taskTab === 'files'" class="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
            <div v-if="taskVideo || taskPictures.length" class="overflow-hidden rounded-lg border border-default bg-black">
              <video v-if="taskVideo" :src="serverUrl(taskVideo.url)" :poster="taskPictures[0] ? serverUrl(taskPictures[0].url) : undefined" controls playsinline preload="metadata" class="max-h-[45dvh] w-full" />
              <a v-else-if="taskPictures[0]" :href="serverUrl(taskPictures[0].url)" target="_blank" rel="noopener noreferrer"><img :src="serverUrl(taskPictures[0].url)" :alt="`Picture ${taskPictures[0].filename}`" class="max-h-[45dvh] w-full object-contain"></a>
            </div>

            <div class="flex flex-wrap items-center gap-2">
              <UButton size="xs" color="neutral" variant="soft" icon="i-ph-paperclip" label="Attach file" :disabled="!can(Permission.writeTasks, selectedTask.projectId) || (session.health?.bindings?.r2 === false && !session.health?.bindings?.kv)" :loading="saving" @click="fileInput?.click()" />
              <label v-if="can(Permission.writeTasks, selectedTask.projectId)" class="inline-flex h-7 cursor-pointer items-center gap-1 rounded-md bg-elevated px-2.5 text-xs font-medium hover:bg-accented">
                <input type="file" accept="video/*,image/*" class="sr-only" aria-label="Add a recording or screenshot" @change="chooseRecording($event, selectedTask!.id)">
                <UIcon name="i-ph-record" class="size-3.5" />Add recording
              </label>
              <UButton v-if="taskRecording && !taskRecording.marks && can(Permission.writeTasks, selectedTask.projectId)" size="xs" icon="i-ph-selection" label="Mark recording" :to="`/projects/mark/${selectedTask.id}`" />
              <input ref="fileInput" type="file" class="hidden" @change="uploadAttachment">
            </div>

            <p v-if="!taskFiles.length" class="text-xs text-muted">No files attached yet.</p>
            <div v-else class="divide-y divide-default">
              <div v-for="attachment in taskFiles" :key="attachment.id" class="space-y-1.5 py-2.5">
                <div class="flex items-center gap-2 text-sm">
                  <UIcon :name="attachment.role === 'recording' ? 'i-ph-film-strip' : 'i-ph-paperclip'" class="size-4 shrink-0 text-muted" />
                  <ULink :to="attachment.url" target="_blank" class="min-w-0 flex-1 truncate">{{ attachment.filename }}</ULink>
                  <UButton v-if="attachment.contentType.startsWith('image/') && selectedTask.coverAttachmentId !== attachment.id && can(Permission.writeTasks, selectedTask.projectId)" color="neutral" variant="ghost" size="xs" label="Set cover" @click="setCover(attachment.id)" />
                  <UButton v-if="attachment.role === 'recording' && !attachment.marks && can(Permission.writeTasks, selectedTask.projectId)" color="primary" variant="soft" size="xs" label="Mark" :to="`/projects/mark/${selectedTask.id}`" />
                  <UButton v-if="can(Permission.writeTasks, selectedTask.projectId)" color="neutral" variant="ghost" size="xs" icon="i-ph-trash" :aria-label="attachment.role === 'recording' ? 'Delete the recording and its frames' : 'Delete file'" @click="deleteAttachment(attachment.id)" />
                </div>
                <video v-if="attachment.role === 'recording' && attachment.contentType.startsWith('video/')" :src="serverUrl(attachment.url)" controls playsinline preload="metadata" class="max-h-72 w-full rounded border border-default" />
                <ol v-if="recordingClips(attachment).length" class="space-y-1 text-sm">
                  <li v-for="(clip, index) in recordingClips(attachment)" :key="index" class="flex gap-2"><span class="font-mono text-primary">{{ index + 1 }}</span><span class="min-w-0 break-words">{{ clip.comment || 'No comment' }}</span></li>
                </ol>
              </div>
              <ul v-if="taskFrames.length" class="grid grid-cols-2 gap-2 pt-3 sm:grid-cols-3">
                <li v-for="frame in taskFrames" :key="frame.id" class="relative">
                  <a :href="serverUrl(frame.url)" target="_blank" rel="noopener noreferrer"><img :src="serverUrl(frame.url)" :alt="`Frame ${frame.filename}`" loading="lazy" class="w-full rounded border border-default" :class="selectedTask.coverAttachmentId === frame.id ? 'ring-2 ring-primary' : ''"></a>
                  <UButton v-if="selectedTask.coverAttachmentId !== frame.id && can(Permission.writeTasks, selectedTask.projectId)" size="xs" color="neutral" variant="solid" label="Cover" class="absolute bottom-1 right-1" @click="setCover(frame.id)" />
                </li>
              </ul>
              <UButton v-if="selectedTask.coverAttachmentId && can(Permission.writeTasks, selectedTask.projectId)" size="xs" color="neutral" variant="ghost" label="Remove cover" class="mt-2" @click="setCover(null)" />
            </div>
          </div>

          <!-- TAB: AGENT -->
          <div v-else-if="selectedTask && taskTab === 'agent'" class="min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-4">
            <fieldset :disabled="!can(Permission.writeTasks, selectedTask.projectId)" class="space-y-2">
              <div v-if="projectOptions.length > 1" class="grid grid-cols-[120px_1fr] items-center gap-2">
                <span class="text-xs text-muted">Project</span>
                <USelect v-model="editTask.projectId" :items="projectOptions" variant="ghost" size="sm" class="w-full" :disabled="Boolean(selectedTask.archivedAt)" />
              </div>
              <div v-if="can(Permission.useComputer, editTask.projectId)" class="grid grid-cols-[120px_1fr] items-center gap-2">
                <span class="text-xs text-muted">Repository</span>
                <USelect v-model="editTask.environmentId" :items="environmentOptions" variant="ghost" size="sm" class="w-full" />
              </div>
              <div class="grid grid-cols-[120px_1fr] items-center gap-2">
                <span class="text-xs text-muted">Report channel</span>
                <USelect v-model="editTask.channelId" :items="channelOptions" variant="ghost" size="sm" class="w-full" />
              </div>
            </fieldset>

            <section v-if="dependencyChoices.length" class="space-y-2 border-t border-default/60 pt-4">
              <h3 class="text-xs font-medium text-muted">Depends on</h3>
              <div class="max-h-40 space-y-1.5 overflow-y-auto">
                <UCheckbox
                  v-for="task in dependencyChoices"
                  :key="task.id"
                  size="sm"
                  :disabled="!can(Permission.writeTasks, selectedTask.projectId)"
                  :model-value="editTask.dependencyIds.includes(task.id)"
                  :label="taskLabel(task)"
                  @update:model-value="value => toggleId(editTask.dependencyIds, task.id, Boolean(value))"
                />
              </div>
            </section>

            <section v-if="selectedTask.factoryState" class="space-y-2 border-t border-default/60 pt-4">
              <p class="text-xs font-medium text-muted">Code: {{ factoryStateLabel(selectedTask.factoryState) }}</p>
              <AgentsTaskMerge :key="`merge-${selectedTask.id}-${selectedTask.factoryState}`" :task-id="selectedTask.id" />
            </section>

            <section v-if="selectedTask.resultSummary || selectedTask.resultDetails" class="space-y-2 border-t border-default/60 pt-4">
              <h3 class="text-xs font-medium text-muted">Result</h3>
              <div class="space-y-2 text-sm">
                <ChatMarkdownView v-if="selectedTask.resultSummary && !selectedTask.resultDetails" :content="selectedTask.resultSummary" />
                <ChatMarkdownView v-if="selectedTask.resultDetails" :content="selectedTask.resultDetails" class="text-xs text-muted" />
              </div>
            </section>
          </div>

          <!-- TAB: OVERVIEW (Linear-inspired flat layout: Title + Description + clean property rows) -->
          <div v-else-if="selectedTask" class="min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-4">
            <UAlert v-if="selectedTask.lastError" color="error" title="Task error" :description="selectedTask.lastError" />

            <fieldset :disabled="!can(Permission.writeTasks, selectedTask.projectId)" class="min-w-0 space-y-4">
              <!-- Title & Description directly on canvas like Linear -->
              <div class="space-y-1">
                <UInput
                  v-model="editTask.title"
                  variant="none"
                  size="xl"
                  placeholder="Task title"
                  aria-label="Title"
                  :disabled="Boolean(selectedTask.archivedAt)"
                  class="w-full"
                  :ui="{ base: 'px-0 text-xl font-semibold text-highlighted' }"
                />
                <UTextarea
                  v-model="editTask.description"
                  variant="none"
                  :rows="3"
                  autoresize
                  placeholder="Add description…"
                  aria-label="Description"
                  :disabled="Boolean(selectedTask.archivedAt)"
                  class="w-full"
                  :ui="{ base: 'px-0 text-sm text-default placeholder:text-dimmed' }"
                />
              </div>

              <!-- Flat Linear-style Properties (zero nested box!) -->
              <dl class="space-y-1 border-t border-default/60 pt-3">
                <div class="grid grid-cols-[96px_1fr] items-center gap-2">
                  <dt class="flex items-center gap-1.5 text-xs text-muted"><UIcon name="i-ph-circle-half" class="size-3.5 text-dimmed" />Status</dt>
                  <dd><USelect v-model="editTask.status" :items="manualStatusOptions" variant="ghost" size="sm" class="w-full" /></dd>
                </div>
                <div class="grid grid-cols-[96px_1fr] items-center gap-2">
                  <dt class="flex items-center gap-1.5 text-xs text-muted"><UIcon name="i-ph-user" class="size-3.5 text-dimmed" />Assignee</dt>
                  <dd><USelect v-model="editTask.assigneeId" :items="assigneeOptions" variant="ghost" size="sm" class="w-full" /></dd>
                </div>
                <div class="grid grid-cols-[96px_1fr] items-center gap-2">
                  <dt class="flex items-center gap-1.5 text-xs text-muted"><UIcon name="i-ph-flag" class="size-3.5 text-dimmed" />Priority</dt>
                  <dd><USelect v-model="editTask.priority" :items="priorityOptions" variant="ghost" size="sm" class="w-full" /></dd>
                </div>
                <div class="grid grid-cols-[96px_1fr] items-center gap-2">
                  <dt class="flex items-center gap-1.5 text-xs text-muted"><UIcon name="i-ph-calendar" class="size-3.5 text-dimmed" />Due</dt>
                  <dd><UInput v-model="editTask.dueAt" type="datetime-local" variant="ghost" size="sm" class="w-full" /></dd>
                </div>
                <div class="grid grid-cols-[96px_1fr] items-center gap-2">
                  <dt class="flex items-center gap-1.5 text-xs text-muted"><UIcon name="i-ph-kanban" class="size-3.5 text-dimmed" />Board</dt>
                  <dd><USelect :model-value="editTask.boardId" :items="boardOptions" variant="ghost" size="sm" class="w-full" @update:model-value="changeEditBoard" /></dd>
                </div>
                <div v-if="allBoards.find(board => board.id === editTask.boardId)?.labels.length" class="grid grid-cols-[96px_1fr] items-start gap-2 pt-1">
                  <dt class="flex items-center gap-1.5 pt-1 text-xs text-muted"><UIcon name="i-ph-tag" class="size-3.5 text-dimmed" />Labels</dt>
                  <dd class="flex flex-wrap gap-1.5">
                    <button
                      v-for="label in allBoards.find(board => board.id === editTask.boardId)?.labels ?? []"
                      :key="label.id"
                      type="button"
                      class="rounded-md border px-2 py-0.5 text-xs transition-colors"
                      :class="editTask.labelIds.includes(label.id) ? 'border-primary/40 bg-primary/15 text-highlighted' : 'border-default text-muted hover:bg-elevated'"
                      @click="toggleId(editTask.labelIds, label.id, !editTask.labelIds.includes(label.id))"
                    >
                      {{ label.name }}
                    </button>
                  </dd>
                </div>
              </dl>

              <!-- Source message -->
              <section v-if="selectedTask.source" class="border-t border-default/60 pt-3 text-xs text-muted" aria-label="Task source">
                <template v-if="selectedTask.source.state === 'available'">
                  <p>From {{ selectedTask.source.authorName || 'a message' }} in <ULink :to="selectedTask.source.path" class="text-primary">{{ selectedTask.source.channelName }}</ULink></p>
                  <p class="mt-1 line-clamp-2 text-default">{{ selectedTask.source.excerpt }}</p>
                </template>
                <p v-else-if="selectedTask.source.state === 'deleted'">From a deleted message in <ULink :to="selectedTask.source.path" class="text-primary">{{ selectedTask.source.channelName }}</ULink>.</p>
                <p v-else>Created from a private conversation.</p>
              </section>

              <!-- Checklist -->
              <section class="space-y-1.5 border-t border-default/60 pt-4">
                <h3 class="text-xs font-medium text-muted">Checklist</h3>
                <div class="space-y-1">
                  <div v-for="item in selectedTask.checklist" :key="item.id" class="flex items-center gap-2 py-0.5">
                    <UCheckbox :model-value="item.completed" :label="item.title" @update:model-value="value => updateChecklistItem(item.id, Boolean(value))" />
                    <UButton class="ml-auto" color="neutral" variant="ghost" size="xs" icon="i-ph-x" aria-label="Remove checklist item" @click="deleteChecklistItem(item.id)" />
                  </div>
                  <UInput v-model="checklistTitle" variant="none" size="sm" icon="i-ph-plus" placeholder="Add checklist item…" class="w-full" :ui="{ base: 'ps-7 text-sm' }" @keyup.enter="addChecklistItem" />
                </div>
              </section>
            </fieldset>

            <!-- Subtasks -->
            <div class="border-t border-default/60 pt-4">
              <TasksHierarchy :key="selectedTask.id" :task="selectedTask" :tasks="allTasks" :dirty="taskDirty" @create="createSubtask" />
            </div>

            <!-- Links -->
            <DataReferences :id="selectedTask.id" type="task" :writable="can(Permission.writeTasks, selectedTask.projectId) && !selectedTask.archivedAt" borderless />
          </div>

          <div v-if="selectedTask && taskDirty && can(Permission.writeTasks, selectedTask.projectId)" class="shrink-0 border-t border-default bg-default px-4 py-2">
            <LayoutSaveBar :dirty="taskDirty" :saving="saving" :disabled="!editTask.title.trim()" @save="saveTask" @reset="fillEditTask(selectedTask)" />
          </div>
        </div>
      </template>
    </USlideover>

    <!-- The creation dialog must sit above the open parent task and its backdrop. -->
    <UModal v-model:open="showTaskForm" :title="newTask.parentTaskId ? 'Create subtask' : 'Create task'" :ui="{ content: 'sm:max-w-2xl' }">
      <template #body>
        <div class="grid gap-4 sm:grid-cols-2">
          <p v-if="newTaskParent" class="text-sm text-muted sm:col-span-2">Subtask of {{ taskLabel(newTaskParent) }}. Shares its board and Project.</p>
          <p v-if="sourceDraft" class="flex items-center gap-2 text-sm text-muted sm:col-span-2"><UIcon name="i-ph-chat-circle-text" class="size-4 shrink-0" />From a message{{ sourceDraft.authorName ? ` by ${sourceDraft.authorName}` : '' }} in {{ sourceDraft.channelName }}. The task links back to it.</p>
          <UFormField v-if="sourceDraft" label="Board" class="sm:col-span-2"><USelect :model-value="activeBoard?.id" :items="boardOptions" class="w-full" @update:model-value="changeNewTaskBoard" /></UFormField>
          <UFormField label="Title" class="sm:col-span-2"><UInput v-model="newTask.title" autofocus class="w-full" @keyup.enter="createTask(false)" /></UFormField>
          <UFormField label="Description" class="sm:col-span-2"><UTextarea v-model="newTask.description" :rows="5" class="w-full" /></UFormField>
          <UFormField label="Assignee"><USelect v-model="newTask.assigneeId" :items="assigneeOptions" class="w-full" /></UFormField>
          <UFormField v-if="projectOptions.length > 1" label="Project" help="For agent work in a repository."><USelect v-model="newTask.projectId" :disabled="Boolean(newTask.parentTaskId)" :items="projectOptions" class="w-full" /></UFormField>
          <UFormField v-if="can(Permission.useComputer, newTask.projectId)" label="Repository environment" help="Uses a dedicated branch in the repository, or an optional fork."><USelect v-model="newTask.environmentId" :items="environmentOptions" class="w-full" /></UFormField>
          <div v-if="newTaskRunProblem" class="space-y-2 sm:col-span-2" role="status"><p class="text-sm text-warning">{{ newTaskRunProblem.message }}</p><div v-if="newTaskRunProblem.fix" class="flex flex-wrap gap-2"><UButton v-if="newTaskRunProblem.fix.grant" label="Give Developer access here" size="sm" :loading="granting" @click="grantProjectWork(newTaskRunProblem.fix.grant)" /><UButton :to="newTaskRunProblem.fix.to" :label="newTaskRunProblem.fix.label" color="neutral" variant="outline" size="sm" /></div></div>
          <p v-else-if="agents.some(agent => agent.id === newTask.assigneeId)" class="text-sm text-muted sm:col-span-2">Assignment does not start a run. Choose Create and run to start immediately, or run it from the task later.</p>
          <UFormField label="Report channel"><USelect v-model="newTask.channelId" :items="channelOptions" class="w-full" /></UFormField>
          <UFormField label="Priority"><USelect v-model="newTask.priority" :items="priorityOptions" class="w-full" /></UFormField>
          <UFormField label="Due"><UInput v-model="newTask.dueAt" type="datetime-local" class="w-full" /></UFormField>
          <div v-if="activeBoard?.labels.length" class="sm:col-span-2">
            <div class="text-sm font-medium mb-2">Labels</div>
            <div class="flex flex-wrap gap-3">
              <UCheckbox v-for="label in activeBoard.labels" :key="label.id" :model-value="newTask.labelIds.includes(label.id)" :label="label.name" @update:model-value="value => toggleId(newTask.labelIds, label.id, Boolean(value))" />
            </div>
          </div>
          <div v-if="boardTasks.length" class="sm:col-span-2">
            <div class="text-sm font-medium mb-2">Dependencies</div>
            <div class="max-h-32 overflow-y-auto space-y-1">
              <UCheckbox v-for="task in boardTasks" :key="task.id" :model-value="newTask.dependencyIds.includes(task.id)" :label="taskLabel(task)" @update:model-value="value => toggleId(newTask.dependencyIds, task.id, Boolean(value))" />
            </div>
          </div>
        </div>
      </template>
      <template #footer>
        <UButton color="neutral" variant="ghost" label="Cancel" @click="showTaskForm = false" />
        <UButton v-if="can(Permission.executeTasks, newTask.projectId) && can(Permission.useAgents, newTask.projectId) && agents.some(agent => agent.id === newTask.assigneeId && agent.status === 'active') && !newTaskRunProblem" label="Create and run" :loading="saving || startingRun" :disabled="!newTask.title.trim()" @click="createTask(true)" />
        <UButton label="Create task" :loading="saving" :disabled="!newTask.title.trim()" @click="createTask(false)" />
      </template>
    </UModal>

    <UModal v-model:open="showConfirm" :title="confirmTitle">
      <template #footer>
        <UButton color="neutral" variant="ghost" label="Cancel" @click="showConfirm = false" />
        <UButton color="error" label="Confirm" :loading="saving" @click="confirmMutation" />
      </template>
    </UModal>
    <TasksRecordingMarker
      v-if="recordingFile && limits.data.value"
      :key="recordingFile.name + recordingFile.size"
      :file="recordingFile" :limits="limits.data.value.limits" :task-id="recordingTaskId"
      @sent="recordingSent" @cancel="recordingFile = null"
    />
  </div>
</template>
