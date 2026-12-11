<script setup lang="ts">
import { useQueryClient } from '@tanstack/vue-query'
import type { TaskDTO, TaskDetailDTO, TaskRelationDTO } from '~~/shared/types'
import { taskDescendants } from '~~/shared/task-hierarchy'
import { Permission } from '~~/shared/permissions'
import { BOARD_ROUTE } from '~~/shared/paths'

const props = withDefaults(defineProps<{
  task: TaskDetailDTO
  tasks: TaskDTO[]
  dirty: boolean
  fullPageLinks?: boolean
}>(), { fullPageLinks: false })
const emit = defineEmits<{ create: [] }>()
const { api } = useApi()
const { can } = useRoleGrants()
const cache = useQueryClient()
const toast = useToast()
const busy = ref(false)
const showLinkControls = ref(false)
const parentChoice = ref<string>()
const childChoice = ref<string>()
watch(() => props.task.id, () => { parentChoice.value = undefined; childChoice.value = undefined; showLinkControls.value = false })
const canWrite = computed(() => can(Permission.writeTasks, props.task.projectId))
const writable = computed(() => canWrite.value && !props.task.archivedAt)
const disabled = computed(() => busy.value || props.dirty)
const scoped = computed(() => props.tasks.filter(t => t.boardId === props.task.boardId && (t.projectId ?? null) === (props.task.projectId ?? null) && !t.archivedAt))
const label = (task: Pick<TaskDTO, 'number' | 'title'>) => `#${task.number} ${task.title}`
const parentChoices = computed(() => {
  const descendants = taskDescendants(props.tasks, props.task.id)
  return scoped.value.filter(t => !descendants.has(t.id) && t.id !== props.task.parentTaskId).map(t => ({ label: label(t), value: t.id }))
})
const childChoices = computed(() => scoped.value.filter(t => !t.parentTaskId && t.id !== props.task.id && !taskDescendants(props.tasks, t.id).has(props.task.id)).map(t => ({ label: label(t), value: t.id })))
const link = (task: TaskRelationDTO) => props.fullPageLinks
  ? `/tasks/${encodeURIComponent(task.id)}`
  : { path: BOARD_ROUTE, query: { board: task.boardId, task: task.id } }
async function setParent(taskId: string, parentTaskId: string | null) {
  if (disabled.value) return
  busy.value = true
  try {
    await api(`/api/tasks/${taskId}`, { method: 'PATCH', body: { parentTaskId } })
    parentChoice.value = undefined; childChoice.value = undefined
    await Promise.all([cache.invalidateQueries({ queryKey: ['boards'] }), cache.invalidateQueries({ queryKey: ['task'] })])
  } catch (error) { toast.add({ title: errorMessage(error), color: 'error' }) }
  finally { busy.value = false }
}
</script>

<template>
  <section class="space-y-2.5" aria-label="Task hierarchy">
    <div v-if="task.parent" class="flex min-w-0 items-center gap-2 rounded-md border border-default bg-muted/30 px-2.5 py-1.5">
      <UIcon name="i-ph-tree-structure" class="size-3.5 shrink-0 text-dimmed" />
      <span class="text-xs text-muted">Parent</span>
      <ULink :to="link(task.parent)" class="min-w-0 flex-1 truncate text-xs font-medium text-primary" :aria-label="`Open parent ${label(task.parent)}`">{{ label(task.parent) }}</ULink>
      <UBadge v-if="task.parent.archivedAt" label="Archived" color="neutral" size="xs" />
      <UButton v-if="canWrite" icon="i-ph-x" aria-label="Detach from parent" color="neutral" variant="ghost" size="xs" :disabled="disabled" @click="setParent(task.id, null)" />
    </div>

    <div class="space-y-2">
      <div class="flex items-center gap-2">
        <h3 class="text-xs font-semibold uppercase tracking-wide text-muted">Subtasks</h3>
        <span v-if="task.subtaskTotal" class="text-xs tabular-nums text-dimmed" role="status">{{ task.subtaskCompleted }}/{{ task.subtaskTotal }}</span>
        <div class="ms-auto flex items-center gap-1">
          <UButton
            v-if="writable && (parentChoices.length || childChoices.length)"
            :label="showLinkControls ? 'Hide links' : 'Link'"
            icon="i-ph-link-simple"
            color="neutral"
            variant="ghost"
            size="xs"
            aria-label="Link tasks"
            :aria-expanded="showLinkControls"
            :disabled="disabled"
            @click="showLinkControls = !showLinkControls"
          />
          <UButton v-if="writable" label="Add subtask" icon="i-ph-plus" color="neutral" variant="ghost" size="xs" :disabled="disabled" @click="emit('create')" />
        </div>
      </div>

      <progress v-if="task.subtaskTotal" :value="task.subtaskCompleted" :max="task.subtaskTotal" aria-label="Subtask completion" class="h-1 w-full accent-primary" />

      <ul v-if="task.subtasks?.length" class="divide-y divide-default rounded-lg border border-default">
        <li v-for="child in task.subtasks" :key="child.id" class="flex min-w-0 items-center gap-2 px-2.5 py-2">
          <UIcon :name="child.status === 'done' ? 'i-ph-check-circle' : 'i-ph-circle'" class="size-4 shrink-0" :class="child.status === 'done' ? 'text-success' : 'text-dimmed'" />
          <ULink :to="link(child)" class="min-w-0 flex-1 truncate text-sm text-highlighted hover:text-primary">{{ label(child) }}</ULink>
          <UBadge :label="child.archivedAt ? 'Archived' : child.status.replace('_', ' ')" color="neutral" variant="subtle" size="xs" class="capitalize" />
          <UButton v-if="canWrite" icon="i-ph-x" :aria-label="`Detach ${label(child)}`" color="neutral" variant="ghost" size="xs" :disabled="disabled" @click="setParent(child.id, null)" />
        </li>
      </ul>

      <div v-if="showLinkControls && writable" class="space-y-2 rounded-lg border border-default bg-muted/20 p-2.5">
        <div v-if="parentChoices.length" class="flex items-end gap-2">
          <UFormField :label="task.parent ? 'Change parent' : 'Parent task'" class="min-w-0 flex-1">
            <USelectMenu v-model="parentChoice" aria-label="Choose parent task" :items="parentChoices" value-key="value" placeholder="Choose a task" size="xs" :disabled="disabled" class="w-full" />
          </UFormField>
          <UButton label="Set parent" size="xs" color="neutral" variant="outline" :disabled="disabled || !parentChoice" @click="setParent(task.id, parentChoice ?? null)" />
        </div>
        <div v-if="childChoices.length" class="flex items-end gap-2">
          <UFormField label="Link existing subtask" class="min-w-0 flex-1">
            <USelectMenu v-model="childChoice" aria-label="Choose existing subtask" :items="childChoices" value-key="value" placeholder="Choose a task" size="xs" :disabled="disabled" class="w-full" />
          </UFormField>
          <UButton label="Link subtask" size="xs" color="neutral" variant="outline" :disabled="disabled || !childChoice" @click="setParent(childChoice!, task.id)" />
        </div>
      </div>

      <p v-if="dirty && writable" class="text-xs text-muted" role="status">Save or reset your edits before changing subtasks.</p>
    </div>
  </section>
</template>
