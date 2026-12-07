<script setup lang="ts">
import { useQuery } from '@tanstack/vue-query'
import { useWindowSize } from '@vueuse/core'
import { browserProfileId, type BrowserProfile, type BrowserProfileId, type BrowserSession } from '~~/shared/browser'

const props = defineProps<{ serverId: string; overlay: boolean; grantedProfile?: BrowserProfileId }>()
const selected = defineModel<BrowserProfileId | ''>({ required: true })
const emit = defineEmits<{ close: []; grant: [profileId: BrowserProfileId | undefined] }>()
const { api } = useApi()
const session = useSessionStore()
const { width: windowWidth } = useWindowSize()
const width = ref(560)
const maxWidth = computed(() => Math.max(480, windowWidth.value - 600))
const viewId = import.meta.client ? crypto.randomUUID() : undefined
const viewport = useTemplateRef('viewport')
const profiles = useQuery({
  queryKey: computed(() => ['browser-profiles', `${props.serverId}/${session.user?.id ?? ''}`]),
  queryFn: ({ signal }) => api<{ profiles: BrowserProfile[] }>('/api/browser/profiles', { signal }),
  enabled: computed(() => Boolean(props.serverId && session.user)),
})
const items = computed(() => [
  { label: 'No profile', value: '' },
  ...(profiles.data.value?.profiles ?? []).map(profile => ({ label: profile.name, value: profile.id })),
])
const selection = computed(() => profiles.data.value?.profiles.find(profile => profile.id === selected.value)?.id)
const view = useQuery({
  queryKey: computed(() => ['browser-chat-view', props.serverId, session.user?.id, selection.value, viewId] as const),
  queryFn: ({ signal, queryKey }) => api<BrowserSession>('/api/browser/session', {
    method: 'POST',
    signal,
    body: { action: 'view', profileId: browserProfileId.parse(queryKey[3]), viewId, viewport: viewport.value?.measure() },
  }),
  enabled: computed(() => Boolean(selection.value && viewId)),
  retry: false,
  refetchInterval: query => query.state.data && 'state' in query.state.data && query.state.data.state === 'running' ? false : 2000,
  refetchOnWindowFocus: false,
})
const viewer = computed(() => {
  const value = view.data.value
  return value && 'state' in value && value.state === 'running' ? value.viewer : undefined
})
</script>

<template>
  <aside
    :class="overlay ? 'absolute inset-0 z-40 w-full' : 'relative border-s border-default'"
    :style="overlay ? undefined : { width: `${Math.min(width, maxWidth)}px` }"
    class="flex min-h-0 shrink-0 flex-col bg-default"
    aria-label="Agent Browser"
  >
    <LayoutResizeHandle v-if="!overlay" v-model="width" :min="360" :max="maxWidth" side="start" label="Resize Browser panel" />
    <header class="df-top-row flex shrink-0 items-center gap-2 border-b border-default px-3">
      <h2 class="text-sm font-semibold">Browser</h2>
      <USelect v-model="selected" :items="items" :loading="profiles.isLoading.value" aria-label="Browser profile" placeholder="Choose a profile" class="ms-auto max-w-52" />
      <UButton icon="i-ph-x" color="neutral" variant="ghost" aria-label="Close Browser panel" @click="emit('close')" />
    </header>
    <div v-if="selection" class="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-default px-3 py-2">
      <p class="text-xs text-muted">{{ grantedProfile ? 'This profile is attached to your next agent message.' : 'Give the agent access for one message.' }}</p>
      <UButton color="neutral" variant="outline" size="sm" :label="grantedProfile ? 'Cancel access' : 'Use for next message'" @click="emit('grant', grantedProfile ? undefined : selection)" />
    </div>
    <BrowserCloudViewport
      ref="viewport" :profile-id="selection" :view-id="viewId" :viewer="viewer"
      :error="profiles.isError.value ? 'Browser profiles could not be loaded.' : undefined"
    >
      <LayoutEmptyState
        class="flex-1" icon="i-ph-globe"
        :title="selection ? 'Waiting for the agent' : 'Choose a Browser profile'"
        :description="selection ? 'Sites the agent opens will appear here.' : 'Choose the profile you want to view or share with this agent.'"
      />
    </BrowserCloudViewport>
  </aside>
</template>
