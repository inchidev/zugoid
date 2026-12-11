<script setup lang="ts">
import { useQuery, useQueryClient } from '@tanstack/vue-query'
import type { DropdownMenuItem } from '@nuxt/ui'
import { useBrowserPageTitle } from '~/composables/useBrowserTabTitle'
import { useSavedItems } from '~/composables/useSavedItems'
import { useRightPanelContext } from '~/composables/useRightPanelContext'
import { changedTaskFields, refreshedTaskEdit, taskEditFields } from '~/utils/task-edit'
import type { CodeEnvironment } from '~~/shared/code-environments'
import { hasPermission, Permission } from '~~/shared/permissions'
import { BOARD_ROUTE, boardPath } from '~~/shared/paths'
import { factoryStateLabel } from '~~/shared/software-factory'
import type { RecordingClip } from '~~/shared/task-recordings'
import { taskStatuses, taskStatusLabels } from '~~/shared/task-status'
import type {
  ChannelDTO,
  MemberDTO,
  TaskAgentDTO,
  TaskAttachmentDTO,
  TaskBoardDTO,
  TaskDetailDTO,
  TaskPriority,
  TaskStatus,
} from '~~/shared/types'

definePageMeta({ layout: 'server', middleware: ['auth', 'manage-tasks'], key: route => String(route.params.id) })

const route = useRoute()
const session = useSessionStore()
const { serverId } = useServer()
const { can } = useRoleGrants()
const { api, serverUrl } = useApi()
const qc = useQueryClient()
const toast = useToast()
const { saveForLater } = useSavedItems()
const { setPeek } = useRightPanelContext()

const taskId = computed(() => String(route.params.id))

const taskQ = useQuery({
  queryKey: computed(() => ['task', taskId.value]),
  queryFn: () => api<{ task: TaskDetailDTO }>(`/api/tasks/${taskId.value}`),
  enabled: computed(() => Boolean(taskId.value)),
})
const task = computed(() => taskQ.data.value?.task ?? null)

const boardsQ = useQuery({
  queryKey: computed(() => ['boards', serverId.value, false]),
  queryFn: () => api<{ boards: TaskBoardDTO[] }>(`/api/servers/${serverId.value}/boards`),
  enabled: computed(() => Boolean(serverId.value)),
})
const allBoards = computed(() => boardsQ.data.value?.boards ?? [])
const allTasks = computed(() => allBoards.value.flatMap(board => board.tasks))
const activeBoard = computed(() => allBoards.value.find(b => b.id === task.value?.boardId) ?? null)

const membersQ = useQuery({
  queryKey: computed(() => ['members', serverId.value]),
  queryFn: () => api<{ members: MemberDTO[] }>(`/api/servers/${serverId.value}/members`),
  enabled: computed(() => Boolean(serverId.value)),
})
const members = computed(() => membersQ.data.value?.members ?? [])

const agentsQ = useQuery({
  queryKey: computed(() => ['task-agents', serverId.value]),
  queryFn: () => api<{ agents: TaskAgentDTO[] }>(`/api/servers/${serverId.value}/task-agents`),
  enabled: computed(() => Boolean(serverId.value)),
})
const agents = computed(() => agentsQ.data.value?.agents ?? [])

const projectsQ = useQuery({
  queryKey: computed(() => ['projects', serverId.value]),
  queryFn: () => api<{ projects: { id: string; name: string; archivedAt: string | null }[] }>(`/api/servers/${serverId.value}/projects`),
  enabled: computed(() => Boolean(serverId.value)),
})
const environmentsQ = useQuery({
  queryKey: computed(() => ['code-environments', serverId.value]),
  queryFn: () => api<{ environments: CodeEnvironment[] }>('/api/code-environments'),
  enabled: computed(() => Boolean(serverId.value)),
})
const channelsQ = useQuery({
  queryKey: computed(() => ['channels', serverId.value]),
  queryFn: () => api<{ channels: ChannelDTO[] }>(`/api/servers/${serverId.value}/channels`),
  enabled: computed(() => Boolean(serverId.value)),
})

useBrowserPageTitle(() => task.value ? `#${task.value.number} ${task.value.title}` : 'Task')

watchEffect(() => {
  if (!task.value) { setPeek(null); return }
  setPeek({
    kind: 'task',
    title: `#${task.value.number} ${task.value.title}`,
    subtitle: `${activeBoard.value?.name || 'Tasks'} · ${task.value.status}`,
    path: `/tasks/${encodeURIComponent(task.value.id)}`,
    summary: task.value.description?.slice(0, 240) || undefined,
  })
})
onBeforeUnmount(() => setPeek(null))

const crumbs = computed(() => {
  const list: Array<{ label: string; to?: string }> = [{ label: 'Tasks', to: BOARD_ROUTE }]
  if (activeBoard.value) list.push({ label: activeBoard.value.name, to: boardPath(activeBoard.value.id) })
  list.push({ label: task.value ? `#${task.value.number}` : 'Task' })
  return list
})

const manualStatusOptions = taskStatuses.map(status => ({ label: taskStatusLabels[status], value: status }))
const priorityOptions: Array<{ label: string; value: TaskPriority }> = [
  { label: 'Low', value: 'low' },
  { label: 'Normal', value: 'normal' },
  { label: 'High', value: 'high' },
  { label: 'Urgent', value: 'urgent' },
]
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
const boardOptions = computed(() => allBoards.value.filter(board => !board.archivedAt).map(board => ({ label: board.name, value: board.id })))
const projectOptions = computed(() => [
  { label: 'No Project', value: null as string | null },
  ...(projectsQ.data.value?.projects ?? []).filter(project => !project.archivedAt).map(project => ({ label: project.name, value: project.id as string | null })),
])
const environmentOptions = computed(() => [
  { label: 'No repository', value: null as string | null },
  ...(environmentsQ.data.value?.environments ?? []).map(env => ({ label: env.name, value: env.id as string | null })),
])
const channelOptions = computed(() => [
  { label: 'Task discussion (default)', value: null as string | null },
  ...(channelsQ.data.value?.channels ?? []).filter(ch => ch.type === 'text').map(ch => ({ label: `# ${ch.name}`, value: ch.id as string | null })),
])

const editTask = reactive({
  title: '',
  description: '',
  priority: 'normal' as TaskPriority,
  dueAt: '',
  assigneeId: null as string | null,
  projectId: null as string | null,
  environmentId: null as string | null,
  channelId: null as string | null,
  labelIds: [] as string[],
  dependencyIds: [] as string[],
  boardId: '',
  status: 'backlog' as TaskStatus,
})

function fillEditTask(value: TaskDetailDTO | null) {
  if (!value) return
  Object.assign(editTask, taskEditFields(value))
}

function hasTaskEdits(value: TaskDetailDTO | null) {
  if (!value || value.archivedAt) return false
  return Object.keys(changedTaskFields(editTask, taskEditFields(value))).length > 0
}

watch(task, (next, previous) => {
  if (previous && next && next.id === previous.id && hasTaskEdits(previous)) {
    Object.assign(editTask, refreshedTaskEdit(editTask, taskEditFields(previous), taskEditFields(next)))
    return
  }
  fillEditTask(next)
}, { immediate: true })

const taskDirty = computed(() => hasTaskEdits(task.value))
const dependencyChoices = computed(() => allBoards.value
  .find(board => board.id === editTask.boardId)?.tasks
  .filter(candidate => candidate.id !== task.value?.id && !candidate.archivedAt) ?? [])

const canWrite = computed(() => Boolean(task.value && can(Permission.writeTasks, task.value.projectId)))
const taskFiles = computed(() => task.value?.attachments.filter(att => att.role !== 'frame') ?? [])
const taskFrames = computed(() => task.value?.attachments.filter(att => att.role === 'frame') ?? [])
const recordingClips = (attachment: TaskAttachmentDTO) => (attachment.marks as { clips?: RecordingClip[] } | null)?.clips ?? []

const mainTab = ref<'overview' | 'discussion' | 'files'>('overview')
const mainTabs = computed(() => [
  { label: 'Overview', value: 'overview' as const },
  { label: 'Discussion', value: 'discussion' as const },
  { label: 'Files', value: 'files' as const, count: taskFiles.value.length || 0 },
])

const saving = ref(false)
const startingRun = ref(false)
const checklistTitle = ref('')
const fileInput = useTemplateRef<HTMLInputElement>('fileInput')
const showSubtaskModal = ref(false)
const subtaskTitle = ref('')
const showDeleteModal = ref(false)

function toIso(value: string) {
  return value ? new Date(value).toISOString() : null
}

function toggleId(list: string[], id: string, selected: boolean) {
  const index = list.indexOf(id)
  if (selected && index === -1) list.push(id)
  if (!selected && index !== -1) list.splice(index, 1)
}

function changeEditBoard(value: string | number | undefined) {
  if (value === undefined || String(value) === editTask.boardId) return
  editTask.boardId = String(value)
  editTask.labelIds.splice(0)
  editTask.dependencyIds.splice(0)
}

async function refresh() {
  await Promise.all([
    qc.invalidateQueries({ queryKey: ['task', taskId.value] }),
    qc.invalidateQueries({ queryKey: ['boards'] }),
  ])
}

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

async function saveTask() {
  if (!task.value) return
  await mutate(async () => {
    const changes = changedTaskFields(editTask, taskEditFields(task.value!))
    const res = await api<{ task: TaskDetailDTO }>(`/api/tasks/${task.value!.id}`, {
      method: 'PATCH',
      body: { ...changes, ...(changes.dueAt === undefined ? {} : { dueAt: toIso(changes.dueAt) }) },
    })
    qc.setQueryData(['task', taskId.value], { task: res.task })
    fillEditTask(res.task)
  }, 'Task saved')
}

async function addChecklistItem() {
  if (!task.value || !checklistTitle.value.trim()) return
  const title = checklistTitle.value
  checklistTitle.value = ''
  await mutate(() => api(`/api/tasks/${task.value!.id}/checklist`, { method: 'POST', body: { title } }))
}

async function updateChecklistItem(id: string, completed: boolean) {
  await mutate(() => api(`/api/task-checklist/${id}`, { method: 'PATCH', body: { completed } }))
}

async function deleteChecklistItem(id: string) {
  await mutate(() => api(`/api/task-checklist/${id}`, { method: 'DELETE' }))
}

async function uploadAttachment(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!task.value || !file) return
  const form = new FormData()
  form.append('file', file)
  await mutate(() => api(`/api/tasks/${task.value!.id}/attachments`, { method: 'POST', body: form }), 'File attached')
}

async function setCover(attachmentId: string | null) {
  if (!task.value) return
  await mutate(() => api(`/api/tasks/${task.value!.id}`, { method: 'PATCH', body: { coverAttachmentId: attachmentId } }), attachmentId ? 'Cover set' : 'Cover removed')
}

async function deleteAttachment(id: string) {
  await mutate(() => api(`/api/task-attachments/${id}`, { method: 'DELETE' }), 'Attachment deleted')
}

async function submitSubtask() {
  const title = subtaskTitle.value.trim()
  if (!task.value || !title) return
  const ok = await mutate(async () => {
    await api(`/api/boards/${task.value!.boardId}/tasks`, {
      method: 'POST',
      body: { title, parentTaskId: task.value!.id, projectId: task.value!.projectId ?? undefined },
    })
  }, 'Subtask created')
  if (ok) {
    subtaskTitle.value = ''
    showSubtaskModal.value = false
  }
}

const taskRunProblem = computed(() => {
  const current = task.value
  if (!current) return 'Task not loaded.'
  if (current.archivedAt) return 'Restore this task before starting its agent.'
  if (taskDirty.value) return 'Save your changes before starting the agent.'
  const agent = agents.value.find(item => item.id === current.assigneeId)
  if (agent?.status === 'paused') return 'Resume the assigned agent before starting.'
  if (!agent || agent.status !== 'active') return 'Assign an active agent to run.'
  const member = members.value.find(item => item.user.id === current.assigneeId)
  if (!member || member.user.kind !== 'agent') return 'Assign an active agent to run.'
  const allowed = (permission: number) => !member.role.permissions || hasPermission(member.role.permissions, permission)
    || Boolean(current.projectId && member.projectPolicies?.some(grant => grant.projectId === current.projectId && hasPermission(grant.permissions, permission)))
  if (!allowed(Permission.readTasks) || !allowed(Permission.executeTasks) || !allowed(Permission.sendMessages)) {
    return `${member.user.displayName} needs task execution access.`
  }
  return ''
})

async function runAgent() {
  const current = task.value
  if (!current || !current.assigneeId || startingRun.value || taskRunProblem.value) return
  startingRun.value = true
  try {
    let channelId = current.channelId || current.discussionChannelId
    if (!channelId) {
      const discussion = await api<{ channelId: string }>(`/api/tasks/${current.id}/discussion`, { method: 'POST' })
      channelId = discussion.channelId
      void qc.invalidateQueries({ queryKey: ['task', taskId.value] })
    }
    const result = await api<{ run: { id: string } }>('/api/agent-runs', {
      method: 'POST',
      body: {
        agentId: current.assigneeId,
        taskId: current.id,
        channelId,
        prompt: `${current.title}\n\n${current.description}`,
        idempotencyKey: crypto.randomUUID(),
      },
    })
    await navigateTo(`/runs/${result.run.id}`)
  }
  catch (error) {
    toast.add({ title: errorMessage(error), color: 'error' })
  }
  finally {
    startingRun.value = false
  }
}

async function copyLink() {
  if (!task.value) return
  try {
    await navigator.clipboard.writeText(`${window.location.origin}/tasks/${encodeURIComponent(task.value.id)}`)
    toast.add({ title: 'Link copied' })
  }
  catch {
    toast.add({ title: 'Could not copy link', color: 'error' })
  }
}

async function archiveTask() {
  if (!task.value) return
  await mutate(() => api(`/api/tasks/${task.value!.id}`, { method: 'PATCH', body: { archived: !task.value!.archivedAt } }), task.value.archivedAt ? 'Task restored' : 'Task moved to Trash')
}

async function confirmDelete() {
  if (!task.value) return
  const boardId = task.value.boardId
  const ok = await mutate(() => api(`/api/tasks/${task.value!.id}`, { method: 'DELETE' }), 'Task deleted')
  if (ok) {
    showDeleteModal.value = false
    await navigateTo(boardPath(boardId), { replace: true })
  }
}

const headerMenu = computed<DropdownMenuItem[][]>(() => {
  if (!task.value) return []
  const primary: DropdownMenuItem[] = [
    { label: 'Copy link', icon: 'i-ph-link', onSelect: () => void copyLink() },
    { label: 'Save for later', icon: 'i-ph-bookmark-simple', onSelect: () => void saveForLater({ kind: 'task', id: task.value!.id }) },
    { label: 'Open on board', icon: 'i-ph-kanban', onSelect: () => void navigateTo({ path: BOARD_ROUTE, query: { board: task.value!.boardId, task: task.value!.id } }) },
  ]
  const groups: DropdownMenuItem[][] = [primary]
  if (can(Permission.manageTasks)) {
    groups.push([
      { label: task.value.archivedAt ? 'Restore task' : 'Move to Trash', icon: task.value.archivedAt ? 'i-ph-arrow-counter-clockwise' : 'i-ph-trash', onSelect: () => void archiveTask() },
      { label: 'Delete permanently', icon: 'i-ph-x-circle', color: 'error', onSelect: () => { showDeleteModal.value = true } },
    ])
  }
  return groups
})
</script>

<template>
  <div class="flex h-full min-h-0 min-w-0 flex-col">
    <LayoutPageHeader icon="i-ph-check-square" :crumbs="crumbs" :loading="taskQ.isPending.value">
      <template #meta>
        <UBadge v-if="task?.archivedAt" label="Trash" color="neutral" variant="subtle" size="sm" />
      </template>
      <template #actions>
        <UButton
          v-if="task && can(Permission.executeTasks, task.projectId) && can(Permission.useAgents, task.projectId) && !taskRunProblem"
          label="Run agent"
          icon="i-ph-play"
          size="xs"
          color="primary"
          variant="soft"
          :loading="startingRun"
          @click="runAgent"
        />
        <UButton
          v-if="task"
          :to="{ path: BOARD_ROUTE, query: { board: task.boardId, task: task.id } }"
          label="Board"
          icon="i-ph-kanban"
          size="xs"
          color="neutral"
          variant="ghost"
        />
        <UDropdownMenu v-if="task && headerMenu.length" :items="headerMenu">
          <UButton color="neutral" variant="ghost" icon="i-ph-dots-three" aria-label="Task actions" />
        </UDropdownMenu>
      </template>
    </LayoutPageHeader>

    <div v-if="taskQ.isPending.value" class="p-6"><LayoutSkeleton variant="document" /></div>
    <LayoutLoadError v-else-if="taskQ.error.value" message="Task did not load." :retry="() => taskQ.refetch()" />
    <LayoutEmptyState v-else-if="!task" icon="i-ph-check-square" title="Task not found" description="It may have been deleted or is outside your access." />

    <div v-else class="flex min-h-0 flex-1 flex-col overflow-hidden lg:flex-row">
      <!-- Left Main Column -->
      <div class="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        <nav aria-label="Task sections" class="flex shrink-0 items-center gap-1 border-b border-default px-5 sm:px-8">
          <button
            v-for="tab in mainTabs"
            :key="tab.value"
            type="button"
            class="relative inline-flex shrink-0 items-center gap-1.5 px-2.5 py-2 text-xs font-medium transition-colors"
            :class="mainTab === tab.value ? 'text-highlighted after:absolute after:inset-x-0 after:bottom-0 after:h-[2px] after:bg-inverted' : 'text-muted hover:text-default'"
            @click="mainTab = tab.value"
          >
            <span>{{ tab.label }}</span>
            <span v-if="'count' in tab && tab.count" class="rounded bg-elevated px-1 text-[10px] tabular-nums text-muted">{{ tab.count }}</span>
          </button>
        </nav>

        <!-- Discussion tab: full-height dedicated conversation -->
        <div v-if="mainTab === 'discussion'" class="flex min-h-0 flex-1 flex-col">
          <TasksDiscussion
            :can-create="canWrite"
            :task-id="task.id"
            :channel-id="task.discussionChannelId"
            :server-id="serverId"
            :members="members"
            full-height
          />
        </div>

        <!-- Files tab -->
        <div v-else-if="mainTab === 'files'" class="min-h-0 flex-1 overflow-y-auto px-5 py-6 sm:px-8">
          <div class="mx-auto max-w-3xl space-y-5">
            <div class="flex items-center gap-2">
              <UButton size="xs" color="neutral" variant="soft" icon="i-ph-paperclip" label="Attach file" :disabled="!canWrite || (session.health?.bindings?.r2 === false && !session.health?.bindings?.kv)" :loading="saving" @click="fileInput?.click()" />
              <input ref="fileInput" type="file" class="hidden" @change="uploadAttachment">
            </div>
            <p v-if="!taskFiles.length" class="text-sm text-muted">No files attached yet.</p>
            <div v-else class="space-y-3">
              <div v-for="attachment in taskFiles" :key="attachment.id" class="space-y-1.5 rounded-lg border border-default p-3">
                <div class="flex items-center gap-2 text-sm">
                  <UIcon :name="attachment.role === 'recording' ? 'i-ph-film-strip' : 'i-ph-paperclip'" class="size-4 shrink-0 text-muted" />
                  <ULink :to="attachment.url" target="_blank" class="min-w-0 flex-1 truncate">{{ attachment.filename }}</ULink>
                  <UButton v-if="attachment.contentType.startsWith('image/') && task.coverAttachmentId !== attachment.id && canWrite" color="neutral" variant="ghost" size="xs" label="Set cover" @click="setCover(attachment.id)" />
                  <UButton v-if="attachment.role === 'recording' && !attachment.marks && canWrite" color="primary" variant="soft" size="xs" label="Mark" :to="`/projects/mark/${task.id}`" />
                  <UButton v-if="canWrite" color="neutral" variant="ghost" size="xs" icon="i-ph-trash" aria-label="Delete file" @click="deleteAttachment(attachment.id)" />
                </div>
                <video v-if="attachment.role === 'recording' && attachment.contentType.startsWith('video/')" :src="serverUrl(attachment.url)" controls playsinline preload="metadata" class="max-h-96 w-full rounded border border-default" />
                <ol v-if="recordingClips(attachment).length" class="space-y-1 text-sm">
                  <li v-for="(clip, index) in recordingClips(attachment)" :key="index" class="flex gap-2"><span class="font-mono text-primary">{{ index + 1 }}</span><span class="min-w-0 break-words">{{ clip.comment || 'No comment' }}</span></li>
                </ol>
              </div>
              <ul v-if="taskFrames.length" class="grid grid-cols-2 gap-2 sm:grid-cols-3">
                <li v-for="frame in taskFrames" :key="frame.id" class="relative">
                  <a :href="serverUrl(frame.url)" target="_blank" rel="noopener noreferrer"><img :src="serverUrl(frame.url)" :alt="`Frame ${frame.filename}`" loading="lazy" class="w-full rounded border border-default" :class="task.coverAttachmentId === frame.id ? 'ring-2 ring-primary' : ''"></a>
                  <UButton v-if="task.coverAttachmentId !== frame.id && canWrite" size="xs" color="neutral" variant="solid" label="Cover" class="absolute bottom-1 right-1" @click="setCover(frame.id)" />
                </li>
              </ul>
            </div>
          </div>
        </div>

        <!-- Overview tab -->
        <div v-else class="min-h-0 flex-1 overflow-y-auto px-5 py-6 sm:px-10">
          <div class="mx-auto max-w-3xl space-y-6">
            <UAlert v-if="task.lastError" color="error" title="Task error" :description="task.lastError" />

            <fieldset :disabled="!canWrite" class="space-y-4">
              <div class="space-y-1">
                <UInput
                  v-model="editTask.title"
                  variant="none"
                  size="xl"
                  placeholder="Task title"
                  aria-label="Title"
                  :disabled="Boolean(task.archivedAt)"
                  class="w-full"
                  :ui="{ base: 'px-0 text-2xl font-semibold text-highlighted sm:text-3xl' }"
                />
                <UTextarea
                  v-model="editTask.description"
                  variant="none"
                  :rows="5"
                  autoresize
                  placeholder="Add description…"
                  aria-label="Description"
                  :disabled="Boolean(task.archivedAt)"
                  class="w-full"
                  :ui="{ base: 'px-0 text-sm text-default placeholder:text-dimmed' }"
                />
              </div>

              <section v-if="task.source" class="border-t border-default/60 pt-3 text-xs text-muted" aria-label="Task source">
                <template v-if="task.source.state === 'available'">
                  <p>From {{ task.source.authorName || 'a message' }} in <ULink :to="task.source.path" class="text-primary">{{ task.source.channelName }}</ULink></p>
                  <p class="mt-1 line-clamp-2 text-default">{{ task.source.excerpt }}</p>
                </template>
                <p v-else-if="task.source.state === 'deleted'">From a deleted message in <ULink :to="task.source.path" class="text-primary">{{ task.source.channelName }}</ULink>.</p>
                <p v-else>Created from a private conversation.</p>
              </section>

              <section class="space-y-1.5 border-t border-default/60 pt-4">
                <h3 class="text-xs font-medium text-muted">Checklist</h3>
                <div class="space-y-1">
                  <div v-for="item in task.checklist" :key="item.id" class="flex items-center gap-2 py-0.5">
                    <UCheckbox :model-value="item.completed" :label="item.title" @update:model-value="value => updateChecklistItem(item.id, Boolean(value))" />
                    <UButton class="ml-auto" color="neutral" variant="ghost" size="xs" icon="i-ph-x" aria-label="Remove checklist item" @click="deleteChecklistItem(item.id)" />
                  </div>
                  <UInput v-model="checklistTitle" variant="none" size="sm" icon="i-ph-plus" placeholder="Add checklist item…" class="w-full" :ui="{ base: 'ps-7 text-sm' }" @keyup.enter="addChecklistItem" />
                </div>
              </section>
            </fieldset>

            <div class="border-t border-default/60 pt-4">
              <TasksHierarchy :key="task.id" :task="task" :tasks="allTasks" :dirty="taskDirty" full-page-links @create="showSubtaskModal = true" />
            </div>

            <section v-if="task.factoryState" class="space-y-2 border-t border-default/60 pt-4">
              <p class="text-xs font-medium text-muted">Code: {{ factoryStateLabel(task.factoryState) }}</p>
              <AgentsTaskMerge :key="`merge-${task.id}-${task.factoryState}`" :task-id="task.id" />
            </section>

            <section v-if="task.resultSummary || task.resultDetails" class="space-y-2 border-t border-default/60 pt-4">
              <h3 class="text-xs font-medium text-muted">Result</h3>
              <div class="space-y-2 text-sm">
                <ChatMarkdownView v-if="task.resultSummary && !task.resultDetails" :content="task.resultSummary" />
                <ChatMarkdownView v-if="task.resultDetails" :content="task.resultDetails" class="text-xs text-muted" />
              </div>
            </section>

            <DataReferences :id="task.id" type="task" :writable="canWrite && !task.archivedAt" borderless />
          </div>
        </div>

        <div v-if="taskDirty && canWrite" class="shrink-0 border-t border-default bg-default px-5 py-2">
          <LayoutSaveBar :dirty="taskDirty" :saving="saving" :disabled="!editTask.title.trim()" @save="saveTask" @reset="fillEditTask(task)" />
        </div>
      </div>

      <!-- Right Properties Sidebar (Linear style: borderless hover rows) -->
      <aside class="w-full shrink-0 overflow-y-auto border-t border-default p-4 lg:w-76 lg:border-s lg:border-t-0">
        <fieldset :disabled="!canWrite" class="space-y-4">
          <div class="space-y-1">
            <h2 class="mb-2 text-xs font-medium text-muted">Properties</h2>
            <div class="grid grid-cols-[88px_1fr] items-center gap-1.5">
              <span class="flex items-center gap-1.5 text-xs text-muted"><UIcon name="i-ph-circle-half" class="size-3.5 text-dimmed" />Status</span>
              <USelect v-model="editTask.status" :items="manualStatusOptions" variant="ghost" size="sm" class="w-full" />
            </div>
            <div class="grid grid-cols-[88px_1fr] items-center gap-1.5">
              <span class="flex items-center gap-1.5 text-xs text-muted"><UIcon name="i-ph-user" class="size-3.5 text-dimmed" />Assignee</span>
              <USelect v-model="editTask.assigneeId" :items="assigneeOptions" variant="ghost" size="sm" class="w-full" />
            </div>
            <div class="grid grid-cols-[88px_1fr] items-center gap-1.5">
              <span class="flex items-center gap-1.5 text-xs text-muted"><UIcon name="i-ph-flag" class="size-3.5 text-dimmed" />Priority</span>
              <USelect v-model="editTask.priority" :items="priorityOptions" variant="ghost" size="sm" class="w-full" />
            </div>
            <div class="grid grid-cols-[88px_1fr] items-center gap-1.5">
              <span class="flex items-center gap-1.5 text-xs text-muted"><UIcon name="i-ph-calendar" class="size-3.5 text-dimmed" />Due</span>
              <UInput v-model="editTask.dueAt" type="datetime-local" variant="ghost" size="sm" class="w-full" />
            </div>
            <div class="grid grid-cols-[88px_1fr] items-center gap-1.5">
              <span class="flex items-center gap-1.5 text-xs text-muted"><UIcon name="i-ph-kanban" class="size-3.5 text-dimmed" />Board</span>
              <USelect :model-value="editTask.boardId" :items="boardOptions" variant="ghost" size="sm" class="w-full" @update:model-value="changeEditBoard" />
            </div>
            <div v-if="allBoards.find(board => board.id === editTask.boardId)?.labels.length" class="grid grid-cols-[88px_1fr] items-start gap-1.5 pt-1">
              <span class="flex items-center gap-1.5 pt-1 text-xs text-muted"><UIcon name="i-ph-tag" class="size-3.5 text-dimmed" />Labels</span>
              <div class="flex flex-wrap gap-1.5">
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
              </div>
            </div>
          </div>

          <div class="space-y-1.5 border-t border-default/60 pt-4">
            <h3 class="mb-1 text-xs font-medium text-muted">Agent & Dev</h3>
            <div v-if="projectOptions.length > 1" class="grid grid-cols-[88px_1fr] items-center gap-1.5">
              <span class="text-xs text-muted">Project</span>
              <USelect v-model="editTask.projectId" :items="projectOptions" variant="ghost" size="sm" class="w-full" :disabled="Boolean(task.archivedAt)" />
            </div>
            <div v-if="can(Permission.useComputer, editTask.projectId)" class="grid grid-cols-[88px_1fr] items-center gap-1.5">
              <span class="text-xs text-muted">Repository</span>
              <USelect v-model="editTask.environmentId" :items="environmentOptions" variant="ghost" size="sm" class="w-full" />
            </div>
            <div class="grid grid-cols-[88px_1fr] items-center gap-1.5">
              <span class="text-xs text-muted">Report</span>
              <USelect v-model="editTask.channelId" :items="channelOptions" variant="ghost" size="sm" class="w-full" />
            </div>

            <div v-if="dependencyChoices.length" class="space-y-1.5 pt-2">
              <div class="text-xs text-muted">Depends on</div>
              <div class="max-h-36 space-y-1 overflow-y-auto">
                <UCheckbox
                  v-for="dep in dependencyChoices"
                  :key="dep.id"
                  size="sm"
                  :model-value="editTask.dependencyIds.includes(dep.id)"
                  :label="`#${dep.number} ${dep.title}`"
                  @update:model-value="value => toggleId(editTask.dependencyIds, dep.id, Boolean(value))"
                />
              </div>
            </div>

            <div v-if="can(Permission.executeTasks, task.projectId) && can(Permission.useAgents, task.projectId)" class="space-y-1.5 pt-2">
              <UButton label="Run assigned agent" icon="i-ph-play" size="xs" variant="soft" block :loading="startingRun" :disabled="Boolean(taskRunProblem)" @click="runAgent" />
              <p v-if="taskRunProblem" class="text-[11px] text-muted">{{ taskRunProblem }}</p>
            </div>
          </div>
        </fieldset>
      </aside>
    </div>

    <UModal v-model:open="showSubtaskModal" title="Add subtask">
      <template #body>
        <form class="space-y-3" @submit.prevent="submitSubtask">
          <UFormField label="Title">
            <UInput v-model="subtaskTitle" placeholder="Subtask title" autofocus class="w-full" />
          </UFormField>
          <div class="flex justify-end gap-2">
            <UButton color="neutral" variant="ghost" label="Cancel" @click="showSubtaskModal = false" />
            <UButton type="submit" label="Create subtask" :loading="saving" :disabled="!subtaskTitle.trim()" />
          </div>
        </form>
      </template>
    </UModal>

    <UModal v-model:open="showDeleteModal" :title="`Delete #${task?.number ?? ''}?`">
      <template #body>
        <p class="text-sm text-muted">Subtasks will be kept and detached.</p>
      </template>
      <template #footer>
        <UButton color="neutral" variant="ghost" label="Cancel" @click="showDeleteModal = false" />
        <UButton color="error" label="Delete task" :loading="saving" @click="confirmDelete" />
      </template>
    </UModal>
  </div>
</template>
