<script setup lang="ts">
import { useQuery, useQueryClient } from '@tanstack/vue-query'
import { useElementSize, useIntervalFn, watchDebounced } from '@vueuse/core'
import { defaultBrowserProfile, fitBrowserViewport, type BrowserBookmark, type BrowserProfile } from '~~/shared/browser'

definePageMeta({ layout: 'server', middleware: ['auth'] })

const { api } = useApi()
const { serverId } = useServer()
const { activeSpace } = useSpaces(serverId)
const session = useSessionStore()
const queryClient = useQueryClient()
const mounted = useMounted()
const sidebarWidth = useSafeLocalStorage('zugoid:browser-sidebar-width', 240)
const sidebarStyle = computed(() => mounted.value ? { '--browser-sidebar-width': `${sidebarWidth.value}px` } : undefined)
const modes = [
  { value: 'cloud', label: 'Cloud', icon: 'i-ph-cloud' },
  { value: 'local', label: 'Local', icon: 'i-ph-app-window' },
] as const
const mode = ref<(typeof modes)[number]['value']>('cloud')
const cloudPane = useTemplateRef('cloudPane')
const { width: paneWidth, height: paneHeight } = useElementSize(cloudPane)
const viewport = computed(() => fitBrowserViewport(paneWidth.value, paneHeight.value))
const viewId = import.meta.client ? crypto.randomUUID() : undefined
const runningAction = ref<'open' | 'pause' | null>(null)
const browserError = ref('')
let viewportUpdate: Promise<unknown> | undefined
const accountScope = computed(() => `${serverId.value}/${session.user?.id ?? ''}`)
const profilesKey = computed(() => ['browser-profiles', accountScope.value])
const storedProfile = useSafeLocalStorage(
  computed(() => `zugoid:browser-profile:${accountScope.value}`),
  String(defaultBrowserProfile.id),
)
const profilesQ = useQuery({
  queryKey: profilesKey,
  enabled: computed(() => Boolean(serverId.value && session.user)),
  queryFn: () => api<{ profiles: BrowserProfile[] }>('/api/browser/profiles'),
})
const profiles = computed(() => profilesQ.data.value?.profiles ?? [defaultBrowserProfile])
const activeProfile = computed(() => profiles.value.find(profile => profile.id === storedProfile.value) ?? defaultBrowserProfile)
const profileUnavailable = computed(() => profilesQ.isPending.value || (profilesQ.isError.value && storedProfile.value !== defaultBrowserProfile.id && activeProfile.value.id !== storedProfile.value))
const browserSessions = ref<Record<string, { state: 'running' | 'paused', viewer?: string }>>({})
const browserSessionKey = computed(() => `${accountScope.value}/${activeProfile.value.id}`)
const viewer = computed(() => browserSessions.value[browserSessionKey.value]?.viewer)
const paused = computed(() => browserSessions.value[browserSessionKey.value]?.state === 'paused')
const bookmarksQ = useQuery({
  queryKey: computed(() => ['browser-bookmarks', serverId.value, activeSpace.value?.id]),
  enabled: computed(() => Boolean(serverId.value && activeSpace.value)),
  queryFn: () => api<{ bookmarks: BrowserBookmark[] }>('/api/browser/bookmarks'),
})
const bookmarks = computed(() => bookmarksQ.data.value?.bookmarks ?? [])

function selectProfile(profile: BrowserProfile) {
  storedProfile.value = profile.id
  browserError.value = ''
}

async function control(action: 'open' | 'pause', url?: string) {
  if (runningAction.value || profileUnavailable.value) return
  const profileId = activeProfile.value.id
  const sessionKey = browserSessionKey.value
  runningAction.value = action
  browserError.value = ''
  try {
    await viewportUpdate?.catch(() => {})
    const size = action === 'open' && cloudPane.value
      ? fitBrowserViewport(cloudPane.value.clientWidth, cloudPane.value.clientHeight)
      : undefined
    const result = await api<{ state: 'running' | 'paused', viewer?: string }>('/api/browser/session', {
      method: 'POST',
      body: { action, profileId, ...(url ? { url } : {}), ...(size ? { viewport: size } : {}), ...(action === 'open' ? { viewId } : {}) },
    })
    browserSessions.value[sessionKey] = result
  } catch (cause) {
    browserError.value = errorMessage(cause)
  } finally {
    runningAction.value = null
  }
}

async function syncViewport() {
  const size = viewport.value
  if (!size || !viewId || !viewer.value || mode.value !== 'cloud' || document.hidden || viewportUpdate || runningAction.value) return
  viewportUpdate = api('/api/browser/session', { method: 'POST', body: { action: 'resize', profileId: activeProfile.value.id, viewId, viewport: size } })
  try {
    await viewportUpdate
  } catch {
    // The viewer stays connected during a temporary failure. The next sync retries.
  } finally {
    viewportUpdate = undefined
    if (viewport.value && (viewport.value.width !== size.width || viewport.value.height !== size.height)) void syncViewport()
  }
}

watchDebounced([paneWidth, paneHeight, viewer], syncViewport, { debounce: 300 })
useIntervalFn(syncViewport, 20_000)

const profileOpen = ref(false)
const profileName = ref('')
const profileError = ref('')
const creatingProfile = ref(false)

function addProfile() {
  profileName.value = ''
  profileError.value = ''
  profileOpen.value = true
}

async function createProfile() {
  if (creatingProfile.value || !profileName.value.trim()) return
  const key = profilesKey.value
  creatingProfile.value = true
  profileError.value = ''
  try {
    const { profile } = await api<{ profile: BrowserProfile }>('/api/browser/profiles', {
      method: 'POST', body: { name: profileName.value },
    })
    await queryClient.cancelQueries({ queryKey: key, exact: true })
    queryClient.setQueryData<{ profiles: BrowserProfile[] }>(key, current => ({
      profiles: [...(current?.profiles ?? [defaultBrowserProfile]), profile],
    }))
    if (key === profilesKey.value) selectProfile(profile)
    profileOpen.value = false
    void queryClient.invalidateQueries({ queryKey: key, exact: true })
  } catch (cause) {
    profileError.value = errorMessage(cause)
  } finally {
    creatingProfile.value = false
  }
}

const editOpen = ref(false)
const editing = ref<BrowserBookmark | null>(null)
const bookmarkName = ref('')
const bookmarkUrl = ref('')
const bookmarkError = ref('')
const saving = ref(false)
const toast = useToast()

function edit(bookmark?: BrowserBookmark) {
  editing.value = bookmark ?? null
  bookmarkName.value = bookmark?.name ?? ''
  bookmarkUrl.value = bookmark?.url ?? ''
  bookmarkError.value = ''
  editOpen.value = true
}

async function save(remove = false) {
  saving.value = true
  bookmarkError.value = ''
  try {
    const id = editing.value?.id
    const body = remove
      ? { action: 'remove', id }
      : { action: id ? 'edit' : 'add', ...(id ? { id } : {}), name: bookmarkName.value, url: bookmarkUrl.value }
    await api('/api/browser/bookmarks', { method: 'POST', body })
    editOpen.value = false
    await bookmarksQ.refetch()
    toast.add({ title: remove ? 'Bookmark removed' : 'Bookmark saved', color: 'success' })
  } catch (cause) {
    bookmarkError.value = errorMessage(cause)
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <section class="flex h-full min-h-0 flex-col">
    <header class="flex min-h-14 shrink-0 flex-wrap items-center gap-3 border-b border-default px-4 py-2">
      <h1 class="text-base font-semibold">Browser</h1>
      <LayoutSegmentedTabs v-model="mode" :items="modes" label="Browser mode" />
      <div v-if="mode === 'cloud'" class="ms-auto flex items-center gap-2">
        <UButton
          v-if="viewer"
          color="neutral" variant="ghost" icon="i-ph-pause"
          label="Pause" :loading="runningAction === 'pause'" :disabled="!!runningAction"
          @click="control('pause')"
        />
        <UButton
          v-else
          color="neutral" variant="outline" icon="i-ph-globe"
          :label="paused ? 'Resume browser' : 'Open browser'" :loading="runningAction === 'open'" :disabled="!!runningAction || profileUnavailable"
          @click="control('open')"
        />
      </div>
    </header>
    <div class="flex min-h-0 flex-1 flex-col md:flex-row">
      <aside
        class="relative flex max-h-52 shrink-0 flex-col border-b border-default bg-muted md:max-h-none md:w-[var(--browser-sidebar-width,240px)] md:border-e md:border-b-0 dark:bg-black"
        :style="sidebarStyle"
        aria-label="Browser sidebar"
      >
        <div class="min-h-0 flex-1 overflow-auto py-2 md:py-3">
          <LayoutNavSection
            label="Shared bookmarks" collapse-key="browser:bookmarks"
            :create-label="activeSpace ? 'Add bookmark' : undefined" @create="edit()"
          >
            <LayoutSkeleton v-if="bookmarksQ.isLoading.value" variant="nav" :rows="2" />
            <LayoutLoadError v-else-if="bookmarksQ.isError.value" inline message="Bookmarks did not load." :retry="bookmarksQ.refetch" />
            <p v-else-if="!bookmarks.length" class="px-2 py-2 text-sm text-muted">No bookmarks in this Space yet.</p>
            <ul v-else>
              <li v-for="bookmark in bookmarks" :key="bookmark.id" class="flex min-w-0 items-center gap-1">
                <LayoutNavRow
                  class="min-w-0 flex-1 disabled:opacity-50" :title="bookmark.url"
                  :disabled="mode === 'local' || !!runningAction || profileUnavailable"
                  @click="control('open', bookmark.url)"
                >
                  <template #leading><UIcon name="i-ph-bookmark-simple" class="size-[18px] shrink-0 text-dimmed" /></template>
                  {{ bookmark.name }}
                </LayoutNavRow>
                <UButton
                  v-if="bookmark.editable" size="xs" color="neutral" variant="ghost" icon="i-ph-pencil-simple"
                  class="size-11 shrink-0 justify-center md:size-7"
                  :aria-label="`Edit ${bookmark.name}`" @click="edit(bookmark)"
                />
              </li>
            </ul>
          </LayoutNavSection>
        </div>
        <footer v-if="mode === 'cloud'" class="shrink-0 border-t border-default px-2 py-2">
          <LayoutLoadError v-if="profilesQ.isError.value" inline message="Profiles did not load." :retry="profilesQ.refetch" />
          <p v-else class="truncate px-1 text-xs font-medium text-muted">
            {{ profilesQ.isPending.value ? 'Loading profiles…' : activeProfile.name }}
          </p>
          <div class="mt-1 flex min-w-0 items-center gap-1">
            <div role="group" aria-label="Browser profiles" class="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto p-1">
              <UTooltip v-for="profile in profiles" :key="profile.id" :text="profile.name">
                <UButton
                  color="neutral" :variant="profile.id === activeProfile.id ? 'soft' : 'ghost'"
                  class="size-11 shrink-0 justify-center rounded-full md:size-8"
                  :class="profile.id === activeProfile.id ? 'ring-1 ring-inset ring-accented' : 'text-muted'"
                  :aria-label="profile.name" :aria-pressed="profile.id === activeProfile.id"
                  :disabled="!!runningAction || profilesQ.isPending.value" @click="selectProfile(profile)"
                >
                  <UIcon v-if="profile.id === defaultBrowserProfile.id" name="i-ph-user" class="size-4" />
                  <span v-else aria-hidden="true">{{ Array.from(profile.name)[0]?.toLocaleUpperCase() }}</span>
                </UButton>
              </UTooltip>
            </div>
            <UTooltip text="Add browser profile">
              <UButton
                size="xs" color="neutral" variant="ghost" icon="i-ph-plus" aria-label="Add browser profile"
                class="size-11 shrink-0 justify-center md:size-8"
                :disabled="!!runningAction || profilesQ.isPending.value || profilesQ.isError.value" @click="addProfile"
              />
            </UTooltip>
          </div>
        </footer>
        <LayoutResizeHandle v-model="sidebarWidth" class="hidden md:block" :min="200" :max="360" label="Resize browser sidebar" />
      </aside>
      <div v-show="mode === 'cloud'" ref="cloudPane" class="flex min-h-0 min-w-0 flex-1 flex-col">
        <UAlert v-if="browserError" class="m-3" color="error" :description="browserError" />
        <iframe
          v-if="viewer" :key="browserSessionKey" :src="viewer" title="Cloud browser" class="min-h-0 w-full flex-1 border-0"
          sandbox="allow-scripts allow-same-origin" referrerpolicy="no-referrer"
        />
        <LayoutEmptyState
          v-else-if="!browserError" class="flex-1" icon="i-ph-globe" title="Cloud browser"
          description="Open your browser or a shared bookmark. Your sign-ins stay in your own profile."
        />
      </div>
      <LayoutEmptyState
        v-if="mode === 'local'" class="flex-1" icon="i-ph-app-window" title="Local browser"
        description="Local browsing will be available in the native Zugoid apps for macOS and Windows."
      />
    </div>
    <UModal v-model:open="profileOpen" title="Add browser profile">
      <template #body>
        <form id="browser-profile" class="space-y-4" @submit.prevent="createProfile">
          <UAlert v-if="profileError" color="error" :description="profileError" />
          <UFormField label="Name">
            <UInput v-model="profileName" autofocus maxlength="40" class="w-full" />
          </UFormField>
        </form>
      </template>
      <template #footer>
        <UButton label="Cancel" color="neutral" variant="ghost" :disabled="creatingProfile" @click="profileOpen = false" />
        <UButton label="Create profile" type="submit" form="browser-profile" :loading="creatingProfile" :disabled="!profileName.trim()" />
      </template>
    </UModal>
    <UModal v-model:open="editOpen" :title="editing ? 'Edit bookmark' : 'Add bookmark'">
      <template #body>
        <form id="browser-bookmark" class="space-y-4" @submit.prevent="save()">
          <UAlert v-if="bookmarkError" color="error" :description="bookmarkError" />
          <UFormField label="Name">
            <UInput v-model="bookmarkName" autofocus maxlength="100" class="w-full" />
          </UFormField>
          <UFormField label="Address">
            <UInput v-model="bookmarkUrl" type="url" placeholder="https://example.com" maxlength="2048" class="w-full" />
          </UFormField>
        </form>
      </template>
      <template #footer>
        <UButton v-if="editing" label="Remove" color="error" variant="ghost" :disabled="saving" @click="save(true)" />
        <UButton label="Cancel" color="neutral" variant="ghost" :disabled="saving" @click="editOpen = false" />
        <UButton label="Save bookmark" type="submit" form="browser-bookmark" :loading="saving" :disabled="!bookmarkName.trim() || !bookmarkUrl.trim()" />
      </template>
    </UModal>
  </section>
</template>
