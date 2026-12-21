<script setup lang="ts">
import { useQuery, useQueryClient } from '@tanstack/vue-query'
import { browserProfileId, type BrowserProfile, type BrowserProfileId, type BrowserSession } from '~~/shared/browser'

const props = defineProps<{ serverId: string; channelId: string; viewId?: string }>()
const selected = defineModel<BrowserProfileId>({ required: true })
type BrowserSharing = { profileId: BrowserProfileId | null }
const { api } = useApi()
const session = useSessionStore()
const toast = useToast()
const queryClient = useQueryClient()
const viewport = useTemplateRef('viewport')
const opening = ref(false)
const openError = ref('')
const saving = ref(false)
const shareKey = computed(() => ['agent-browser-profile', props.serverId, session.user?.id, props.channelId] as const)
const sharing = useQuery({
  queryKey: shareKey,
  queryFn: ({ queryKey, signal }) => api<BrowserSharing>(`/api/browser/conversations/${queryKey[3]}`, { signal }),
  enabled: computed(() => Boolean(props.serverId && session.user)),
  refetchOnMount: 'always',
})
const sharedProfile = computed(() => sharing.data.value?.profileId)
watch(sharedProfile, profileId => { if (profileId) selected.value = profileId }, { immediate: true })
const profiles = useQuery({
  queryKey: computed(() => ['browser-profiles', `${props.serverId}/${session.user?.id ?? ''}`]),
  queryFn: ({ signal }) => api<{ profiles: BrowserProfile[] }>('/api/browser/profiles', { signal }),
  enabled: computed(() => Boolean(props.serverId && session.user)),
})
const items = computed(() => (profiles.data.value?.profiles ?? []).map(profile => ({ label: profile.name, value: profile.id })))
const selection = computed(() => items.value.find(profile => profile.value === selected.value)?.value)
const sharedName = computed(() => items.value.find(profile => profile.value === sharedProfile.value)?.label)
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

async function shareProfile(profileId: BrowserProfileId | null) {
  if (saving.value) return
  const key = shareKey.value
  saving.value = true
  try {
    await queryClient.cancelQueries({ queryKey: key, exact: true })
    const result = await api<BrowserSharing>(`/api/browser/conversations/${key[3]}`, { method: 'PUT', body: { profileId } })
    queryClient.setQueryData(key, result)
  } catch (error) {
    toast.add({ title: errorMessage(error), color: 'error' })
  } finally {
    saving.value = false
  }
}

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
  <div data-private class="flex min-h-0 min-w-0 flex-1 flex-col">
    <div class="flex shrink-0 flex-wrap items-center gap-2 border-b border-default p-2">
      <USelect
        v-model="selected" :items="items" :loading="profiles.isLoading.value" :disabled="opening || saving"
        aria-label="Browser profile" placeholder="Choose a profile" size="sm" class="min-w-24 flex-1"
      />
      <UButton
        v-if="selection && sharing.data.value"
        color="neutral" variant="ghost" size="sm" :label="sharedProfile === selection ? 'Stop sharing' : 'Share with agent'" :loading="saving"
        @click="shareProfile(sharedProfile === selection ? null : selection)"
      />
      <div v-if="sharedProfile && sharedProfile !== selection" class="flex w-full items-center justify-between gap-2">
        <span class="min-w-0 truncate text-xs text-muted">Agent uses {{ sharedName ?? 'the shared profile' }}</span>
        <UButton color="neutral" variant="ghost" size="sm" label="Stop sharing" :loading="saving" @click="shareProfile(null)" />
      </div>
    </div>
    <LayoutLoadError v-if="sharing.isError.value" inline message="Browser sharing did not load." :retry="sharing.refetch" />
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
