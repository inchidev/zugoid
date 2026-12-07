<script setup lang="ts">
import { useQuery, useQueryClient } from '@tanstack/vue-query'
import { browserProfileId, type BrowserProfile, type BrowserProfileId, type BrowserSession } from '~~/shared/browser'

const props = defineProps<{ serverId: string; viewId?: string; grantedProfile?: BrowserProfileId }>()
const selected = defineModel<BrowserProfileId>({ required: true })
const emit = defineEmits<{ grant: [profileId: BrowserProfileId | undefined] }>()
const { api } = useApi()
const session = useSessionStore()
const queryClient = useQueryClient()
const viewport = useTemplateRef('viewport')
const opening = ref(false)
const openError = ref('')
const profiles = useQuery({
  queryKey: computed(() => ['browser-profiles', `${props.serverId}/${session.user?.id ?? ''}`]),
  queryFn: ({ signal }) => api<{ profiles: BrowserProfile[] }>('/api/browser/profiles', { signal }),
  enabled: computed(() => Boolean(props.serverId && session.user)),
})
const items = computed(() => (profiles.data.value?.profiles ?? []).map(profile => ({ label: profile.name, value: profile.id })))
const selection = computed(() => items.value.find(profile => profile.value === selected.value)?.value)
const viewKey = computed(() => ['browser-chat-view', props.serverId, session.user?.id, selection.value, props.viewId] as const)

watch(selection, () => { openError.value = '' })

const view = useQuery({
  queryKey: viewKey,
  queryFn: ({ signal, queryKey }) => api<BrowserSession>('/api/browser/session', {
    method: 'POST',
    signal,
    body: { action: 'view', profileId: browserProfileId.parse(queryKey[3]), viewId: queryKey[4], viewport: viewport.value?.measure() },
  }),
  enabled: computed(() => Boolean(selection.value && props.viewId) && !opening.value),
  retry: false,
  refetchOnMount: 'always',
  refetchInterval: query => {
    const value = query.state.data
    return opening.value || (value && 'state' in value && value.state === 'running') ? false : 2000
  },
  refetchOnWindowFocus: false,
})
const viewer = computed(() => {
  const value = view.data.value
  return value && 'state' in value && value.state === 'running' ? value.viewer : undefined
})
const browserError = computed(() => viewer.value ? '' : openError.value || (view.error.value ? errorMessage(view.error.value) : ''))

async function openBrowser() {
  const profileId = selection.value
  const viewId = props.viewId
  if (!profileId || !viewId || opening.value) return
  const queryKey = viewKey.value
  opening.value = true
  openError.value = ''
  try {
    await queryClient.cancelQueries({ queryKey, exact: true })
    const result = await api<BrowserSession>('/api/browser/session', {
      method: 'POST',
      body: { action: 'open', profileId, viewId, viewport: viewport.value?.measure() },
    })
    queryClient.setQueryData(queryKey, result)
  }
  catch (error) {
    openError.value = errorMessage(error)
  }
  finally {
    opening.value = false
  }
}
</script>

<template>
  <div class="flex min-h-0 min-w-0 flex-1 flex-col">
    <div class="flex shrink-0 flex-wrap items-center gap-2 border-b border-default p-2">
      <USelect
        v-model="selected" :items="items" :loading="profiles.isLoading.value" :disabled="opening"
        aria-label="Browser profile" placeholder="Choose a profile" size="sm" class="min-w-24 flex-1"
      />
      <UButton
        v-if="selection" color="neutral" variant="ghost" size="sm"
        :label="grantedProfile === selection ? 'Cancel access' : 'Use for next message'"
        @click="emit('grant', grantedProfile === selection ? undefined : selection)"
      />
    </div>
    <LayoutLoadError v-if="profiles.isError.value" inline message="Browser profiles did not load." :retry="profiles.refetch" />
    <UAlert v-else-if="browserError && !opening" color="error" :description="browserError" class="m-2 shrink-0" />
    <BrowserCloudViewport
      ref="viewport" :profile-id="selection" :view-id="viewId" :viewer="viewer" :busy="opening"
    >
      <div v-if="selection" class="grid min-h-0 flex-1 place-items-center p-4">
        <UButton
          label="Open browser" icon="i-ph-globe" color="neutral" variant="outline"
          :loading="opening" :disabled="!viewId" @click="openBrowser"
        />
      </div>
      <LayoutEmptyState v-else class="min-h-0 flex-1" icon="i-ph-globe" title="Choose a Browser profile" />
    </BrowserCloudViewport>
  </div>
</template>
