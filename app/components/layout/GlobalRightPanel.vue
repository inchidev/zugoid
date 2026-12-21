<script setup lang="ts">
import { useQuery, useQueryClient } from '@tanstack/vue-query'
import type { BrowserProfileId } from '~~/shared/browser'
import type { MemberDTO } from '~~/shared/types'
import { pausedSections } from '~~/shared/features'
import { serverNavigationSection } from '~~/shared/server-navigation'
import { useSwipeToClose } from '~/composables/useSwipeToClose'

const props = defineProps<{
  serverId: string
  overlay?: boolean
  floating?: boolean
}>()

const ui = useUiStore()
const session = useSessionStore()
const { api } = useApi()
const qc = useQueryClient()
const toast = useToast()
const route = useRouter().currentRoute
const isMobile = useIsMobile()
const hiddenSections = useHiddenSections()
const { activeSpace, spaces } = useSpaces(() => props.serverId)
const { currentContext, pendingPrompt, askAgent, consumePendingPrompt } = useRightPanelContext()

const isOverlay = computed(() => Boolean(props.overlay || isMobile.value))
const swipe = useSwipeToClose(() => {
  if (isMobile.value) ui.mobilePane = 'chat'
  else ui.globalRightPanelOpen = false
})

const browserAvailable = computed(() => !pausedSections.has('browser') && !hiddenSections.value.has('browser'))
const activeTab = computed({
  get: () => ui.globalRightPanelTab === 'browser' && !browserAvailable.value ? 'agent' : ui.globalRightPanelTab,
  set: value => { ui.globalRightPanelTab = value },
})

const tabs = computed<Array<{ value: 'agent' | 'context' | 'browser'; label: string }>>(() => [
  { value: 'agent', label: 'Agent' },
  { value: 'context', label: 'Context' },
  ...(browserAvailable.value ? [{ value: 'browser' as const, label: 'Browser' }] : []),
])

type PersonalAgent = { agentId: string; spaceId: string | null; channelId: string | null }
const personalQ = useQuery({
  queryKey: computed(() => ['personal-agent', props.serverId, session.user?.id]),
  queryFn: () => api<{ personal: PersonalAgent | null; choices: { id: string; name: string; spaceId: string }[] }>('/api/personal-agent'),
  enabled: computed(() => Boolean(props.serverId && session.user)),
})

const personal = computed(() => personalQ.data.value?.personal ?? null)
const personalChannelId = computed(() => personal.value?.channelId || '')
const personalAgentId = computed(() => personal.value?.agentId || undefined)

const membersQ = useQuery({
  queryKey: computed(() => ['members', props.serverId]),
  queryFn: () => api<{ members: MemberDTO[] }>(`/api/servers/${props.serverId}/members`),
  enabled: computed(() => Boolean(props.serverId)),
})
const members = computed(() => membersQ.data.value?.members ?? [])

// Live socket for My Agent inside the side panel.
const { send, retry } = useChannelSocket(() => personalChannelId.value)
const { can } = usePermissions(members)
const canApproveAgent = computed(() => can('approveAgentActions' as never))

const includeContext = ref(true)
const activating = ref(false)
const selectedBrowserProfile = ref<BrowserProfileId>('default' as BrowserProfileId)
const browserViewId = computed(() => `panel-${props.serverId}-${session.user?.id ?? 'anon'}`)

async function activatePersonalAgent() {
  if (activating.value) return
  activating.value = true
  try {
    const spaceId = activeSpace.value?.id ?? spaces.value.find(space => space.role && !space.suspended)?.id
    const res = await api<{ personal: PersonalAgent }>('/api/personal-agent', { method: 'POST', body: { spaceId } })
    qc.setQueryData(['personal-agent', props.serverId, session.user?.id], { personal: res.personal, choices: [] })
    await qc.invalidateQueries({ queryKey: ['dms'] })
  }
  catch (err) {
    toast.add({ title: errorMessage(err), color: 'error' })
  }
  finally {
    activating.value = false
  }
}

function sendWithOptionalContext(payload: Record<string, unknown>) {
  if (props.floating && payload.t === 'message.create') openAgent()
  if (
    includeContext.value
    && payload.t === 'send'
    && typeof payload.content === 'string'
    && payload.content.trim()
    && !payload.content.startsWith('[Context:')
  ) {
    const ctx = currentContext.value
    const path = ctx.path || route.value.fullPath
    const prefix = `[Context: ${ctx.title} (${path})]\n\n`
    return send({ ...payload, content: prefix + payload.content } as never)
  }
  return send(payload as never)
}

watch([pendingPrompt, personalChannelId], ([prompt, channelId]) => {
  if (!prompt || !channelId) return
  const text = consumePendingPrompt()
  if (text) ui.setComposerDraft(channelId, text)
}, { immediate: true })

const currentSection = computed(() => serverNavigationSection(route.value.path))
const quickPrompts = computed(() => {
  switch (currentSection.value) {
    case 'inbox':
      return [
        { label: 'Summarize what needs my attention', prompt: 'Summarize what is currently waiting on me in my Inbox and suggest priorities.' },
        { label: 'Draft replies for unread mail', prompt: 'Check my unread mailboxes and suggest short replies I can review.' },
      ]
    case 'tasks':
      return [
        { label: 'Prioritize this board', prompt: 'Review the current tasks on this board and suggest what to tackle next.' },
        { label: 'Break down a task', prompt: 'Help me break down the current task into clear actionable steps.' },
      ]
    case 'customers':
      return [
        { label: 'Draft a customer reply', prompt: 'Draft a clear, concise reply for this customer conversation (do not send without my approval).' },
        { label: 'Turn this into a task', prompt: 'Summarize this customer thread into a well-structured Task for our team.' },
      ]
    case 'data':
      return [
        { label: 'Summarize this page', prompt: 'Summarize this Data page and list any open questions or next steps.' },
        { label: 'Improve structure', prompt: 'Suggest how to make this document clearer and easier to scan.' },
      ]
    case 'factory':
      return [
        { label: 'Review active runs', prompt: 'Check the latest Factory runs and summarize any failures or pending approvals.' },
      ]
    default:
      return [
        { label: 'Help with this view', prompt: 'Help me with what I am looking at right now.' },
      ]
  }
})

function closePanel() {
  if (isMobile.value) ui.mobilePane = 'chat'
  else ui.globalRightPanelOpen = false
}

function openAgent() {
  if (isMobile.value) {
    ui.globalRightPanelTab = 'agent'
    ui.mobilePane = 'assistant'
  }
  else ui.openGlobalRightPanel('agent')
}
</script>

<template>
  <aside
    id="global-right-panel"
    class="flex min-h-0 shrink-0 flex-col"
    :class="floating ? 'w-full rounded-lg shadow-lg ring ring-default' : [
      'overflow-hidden bg-muted dark:bg-black',
      isOverlay ? 'absolute inset-0 z-30 w-full' : 'relative hidden border-s border-default md:flex',
    ]"
    :style="!floating && !isOverlay ? { width: `${ui.rightPanelWidth}px` } : undefined"
    aria-label="Assistant and context panel"
    v-on="floating ? {} : swipe"
  >
    <LayoutResizeHandle
      v-if="!floating && !isOverlay"
      v-model="ui.rightPanelWidth"
      :min="260"
      :max="640"
      side="start"
      label="Resize right panel"
    />

    <header v-if="!floating" class="df-top-row flex shrink-0 items-stretch border-b border-default bg-muted dark:bg-black">
      <LayoutEdgeTabs v-model="activeTab" :items="tabs" label="Side panel views" class="h-full min-w-0 flex-1" />
      <div class="flex shrink-0 items-center px-1.5">
        <UButton
          icon="i-ph-x"
          color="neutral"
          variant="ghost"
          size="sm"
          square
          aria-label="Close side panel"
          @click="closePanel"
        />
      </div>
    </header>

    <!-- Tab 1: My Agent companion with current-page context -->
    <div v-if="floating || activeTab === 'agent'" class="flex min-h-0 flex-1 flex-col">
      <div v-if="!floating" class="flex shrink-0 items-center gap-2 border-b border-default bg-default/40 px-3 py-2 text-xs">
        <UIcon name="i-ph-sparkle" class="size-3.5 shrink-0 text-primary" aria-hidden="true" />
        <span class="min-w-0 flex-1 truncate text-muted" :title="`${currentContext.title} (${currentContext.path || route.fullPath})`">
          {{ currentContext.title }}
        </span>
        <UButton
          size="xs"
          :color="includeContext ? 'primary' : 'neutral'"
          :variant="includeContext ? 'soft' : 'ghost'"
          :label="includeContext ? 'Context on' : 'Context off'"
          @click="includeContext = !includeContext"
        />
      </div>

      <UButton
        v-if="floating && !personalChannelId" icon="i-ph-sparkle" color="neutral" variant="subtle"
        class="h-[var(--df-footer-row-height)] justify-center bg-default"
        label="Open My agent" :loading="personalQ.isPending.value" @click="openAgent"
      />
      <div v-else-if="personalQ.isPending.value" class="p-4">
        <LayoutSkeleton variant="rows" />
      </div>
      <div v-else-if="!personalChannelId" class="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
        <div class="flex size-12 items-center justify-center rounded-2xl bg-elevated text-primary">
          <UIcon name="i-ph-sparkle" class="size-6" aria-hidden="true" />
        </div>
        <div class="space-y-1">
          <h3 class="text-sm font-semibold text-highlighted">My agent</h3>
          <p class="text-xs leading-5 text-muted">Keep a personal agent beside every screen — inbox, tasks, mail and data.</p>
        </div>
        <UButton label="Activate My agent" icon="i-ph-sparkle" size="sm" :loading="activating" @click="activatePersonalAgent" />
      </div>
      <template v-else>
        <ChatMessageList
          v-if="!floating"
          class="min-h-0 flex-1"
          :channel-id="personalChannelId"
          :members="members"
          channel-name="My agent"
          is-dm
          :can-pin="false"
          :can-moderate="false"
          :can-create-tasks="false"
          @read="(messageId, generation) => send({ t: 'read', messageId, generation })"
          @retry="retry"
        />
        <div class="shrink-0" :class="{ 'border-t border-default bg-default/40': !floating }">
          <ChatComposer
            :compact="floating"
            :channel-id="personalChannelId"
            :server-id="serverId"
            :members="members"
            :send="sendWithOptionalContext"
            :agent-id="personalAgentId"
            placeholder="Ask My agent…"
          >
            <template v-if="!floating" #activity>
              <ChatAgentActivity :channel-id="personalChannelId" :members="members" :send="send" :can-approve="canApproveAgent" />
            </template>
            <template v-if="floating" #trailing>
              <UTooltip text="Open chat on the right">
                <UButton color="neutral" variant="ghost" icon="i-ph-sidebar-simple" class="self-center" :ui="{ leadingIcon: '-scale-x-100' }" aria-label="Open My agent chat" @click="openAgent" />
              </UTooltip>
            </template>
          </ChatComposer>
        </div>
      </template>
    </div>

    <!-- Tab 2: Contextual Peek & quick actions for current screen -->
    <div v-else-if="activeTab === 'context'" class="min-h-0 flex-1 space-y-4 overflow-y-auto p-3.5">
      <div class="rounded-xl border border-default bg-default p-3.5">
        <p class="text-[11px] font-semibold uppercase tracking-wide text-muted">{{ currentContext.subtitle || 'Current view' }}</p>
        <h3 class="mt-1 text-sm font-semibold text-highlighted">{{ currentContext.title }}</h3>
        <p v-if="currentContext.summary" class="mt-1.5 text-xs leading-5 text-muted">{{ currentContext.summary }}</p>
        <p class="mt-2 truncate font-mono text-[11px] text-dimmed">{{ currentContext.path || route.fullPath }}</p>
      </div>

      <div v-if="currentContext.actions?.length" class="space-y-1.5">
        <p class="px-1 text-[11px] font-semibold uppercase tracking-wide text-muted">Actions</p>
        <UButton
          v-for="action in currentContext.actions"
          :key="action.label"
          :label="action.label"
          :icon="action.icon"
          :to="action.to"
          color="neutral"
          variant="soft"
          block
          size="sm"
          class="justify-start"
          @click="action.prompt ? askAgent(action.prompt) : undefined"
        />
      </div>

      <div class="space-y-1.5">
        <p class="px-1 text-[11px] font-semibold uppercase tracking-wide text-muted">Ask My agent</p>
        <button
          v-for="item in quickPrompts"
          :key="item.label"
          type="button"
          class="flex w-full items-center gap-2 rounded-lg border border-default bg-default px-3 py-2.5 text-start text-xs font-medium text-default transition-colors hover:bg-elevated hover:text-highlighted"
          @click="askAgent(item.prompt)"
        >
          <UIcon name="i-ph-sparkle" class="size-4 shrink-0 text-primary" aria-hidden="true" />
          <span class="min-w-0 flex-1">{{ item.label }}</span>
          <UIcon name="i-ph-arrow-right" class="size-3.5 shrink-0 text-muted" aria-hidden="true" />
        </button>
      </div>

      <div v-if="personalChannelId" class="pt-1">
        <UButton
          :to="`/agents/${personalChannelId}`"
          label="Open full My agent chat"
          icon="i-ph-arrow-up-right"
          color="neutral"
          variant="ghost"
          size="xs"
          block
          @click="closePanel"
        />
      </div>
    </div>

    <!-- Tab 3: Shared Browser right beside any screen -->
    <div v-else-if="activeTab === 'browser' && browserAvailable" class="flex min-h-0 flex-1 flex-col">
      <ChatBrowserPanel
        v-if="personalChannelId"
        :key="`global:${personalChannelId}:${session.user?.id}`"
        v-model="selectedBrowserProfile"
        :server-id="serverId"
        :channel-id="personalChannelId"
        :view-id="browserViewId"
      />
      <div v-else class="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
        <UIcon name="i-ph-globe" class="size-8 text-muted" aria-hidden="true" />
        <p class="text-xs text-muted">Activate My agent to share a live browser session in the side panel.</p>
        <UButton label="Activate My agent" size="sm" :loading="activating" @click="activatePersonalAgent" />
      </div>
    </div>
  </aside>
</template>
