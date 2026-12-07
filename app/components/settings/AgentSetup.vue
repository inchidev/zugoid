<script setup lang="ts">
import { useQuery } from '@tanstack/vue-query'
import type { FactoryChecklist, FactoryChecklistStep } from '~~/server/utils/factory-checklist'

const props = defineProps<{ serverId: string }>()
const emit = defineEmits<{ close: []; section: [section: 'models' | 'environments' | 'compute'] }>()
const { api } = useApi()
const nav = useNavActions()
const { data: checklist, isPending, isError, refetch } = useQuery({
  queryKey: computed(() => ['factory-checklist', props.serverId]),
  queryFn: () => api<FactoryChecklist>('/api/factory/checklist'),
})

function create(dialog: Ref<boolean>) {
  emit('close')
  dialog.value = true
}

function openPage(path: string) {
  // A direct settings route unmounts on navigation. Close the settings overlay
  // explicitly when the checklist was opened from the Server menu.
  nav.serverSettingsOpen.value = false
  return navigateTo(path)
}

function project() {
  if (checklist.value?.projectId) return openPage(`/projects/${checklist.value.projectId}`)
}

const steps: { key: FactoryChecklistStep; title: string; description: string; action: string; go: () => unknown }[] = [
  { key: 'models', title: 'Connect a model', description: 'OpenRouter, an Anthropic API key or ChatGPT. Keys stay encrypted on this Server.', action: 'Add provider', go: () => emit('section', 'models') },
  { key: 'agent', title: 'Create an agent', description: 'Name it and pick its model. Project access comes later, per project.', action: 'Create agent', go: () => create(nav.createAgentOpen) },
  { key: 'git', title: 'Connect GitHub, GitLab, Gitea or Forgejo', description: 'A GitHub App, GitLab access token or Gitea or Forgejo bot account limited to the repositories you choose. Or create the Project’s repository inside Zugoid on a Cloudflare Server with Compute enabled.', action: 'Connect', go: () => emit('section', 'environments') },
  { key: 'computer', title: 'Add a computer', description: 'Where agents run commands: a Compute Node on your VPS, or Cloudflare Containers in your account.', action: 'Add computer', go: () => emit('section', 'compute') },
  { key: 'project', title: 'Create a project', description: 'It gathers a repository, its tasks and who may work on them. The first one brings a task board.', action: 'Create project', go: () => create(nav.createProjectOpen) },
  { key: 'repository', title: 'Connect a repository', description: 'Pick the repository, base branch, required checks and preview domains in the project.', action: 'Open project', go: project },
  { key: 'access', title: 'Give the agent project access', description: 'The Developer policy lets it run tasks, use the computer and open pull requests in that project.', action: 'Open project', go: project },
  { key: 'run', title: 'Run a first task', description: 'Describe the change, assign the agent and choose Create and run. It ends in a draft pull request.', action: 'New task', go: () => openPage('/projects/board') },
]
const completed = computed(() => steps.filter(step => checklist.value?.steps[step.key]).length)
const next = computed(() => steps.find(step => !checklist.value?.steps[step.key])?.key)
</script>

<template>
  <SettingsHeader title="Agent setup" description="Set up your Server for agent work. Steps are checked off as you complete them." />
  <UButton
    v-if="checklist?.steps.models"
    class="mt-4"
    label="Set up with My agent"
    icon="i-ph-sparkle"
    variant="soft"
    @click="openPage('/agents/mine?setup=1')"
  />
  <LayoutSkeleton v-if="isPending" variant="nav" class="mt-6" :rows="4" />
  <LayoutLoadError v-else-if="isError" message="Agent setup did not load." :retry="refetch" />
  <section v-else-if="checklist" aria-labelledby="agent-setup-progress" class="mt-6 rounded-lg border border-default px-4 sm:px-5">
    <h2 id="agent-setup-progress" class="border-b border-default py-3 text-sm font-medium tabular-nums text-muted">{{ completed }} of {{ steps.length }} done</h2>
    <ol class="divide-y divide-default">
      <li v-for="step in steps" :key="step.key" class="grid grid-cols-[auto_minmax(0,1fr)] items-start gap-x-3 gap-y-2 py-3 sm:grid-cols-[auto_minmax(0,1fr)_auto] sm:items-center" :data-step="step.key">
        <UIcon :name="checklist.steps[step.key] ? 'i-ph-check-circle' : 'i-ph-circle'" aria-hidden="true" class="size-5" :class="checklist.steps[step.key] ? 'text-primary' : 'text-dimmed'" />
        <div class="min-w-0">
          <p class="text-sm font-medium" :class="checklist.steps[step.key] ? 'text-muted line-through' : 'text-highlighted'">
            {{ step.title }}<span v-if="checklist.steps[step.key]" class="sr-only"> (done)</span>
          </p>
          <p v-if="!checklist.steps[step.key]" class="mt-0.5 text-xs text-muted">{{ step.description }}</p>
        </div>
        <UButton v-if="!checklist.steps[step.key] && (step.key === next || !['repository', 'access', 'run'].includes(step.key))" class="col-start-2 justify-self-start sm:col-start-3 sm:justify-self-end" :label="step.action" size="sm" :color="step.key === next ? 'primary' : 'neutral'" :variant="step.key === next ? 'solid' : 'outline'" @click="step.go()" />
      </li>
    </ol>
  </section>
</template>
