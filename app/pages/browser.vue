<script setup lang="ts">
import { useQuery, useQueryClient } from '@tanstack/vue-query'
import { defaultBrowserProfile, type BrowserBookmark, type BrowserProfile } from '~~/shared/browser'

definePageMeta({ layout: 'server', middleware: ['auth'] })

const { api } = useApi()
const { serverId } = useServer()
const { activeSpace } = useSpaces(serverId)
const session = useSessionStore()
const queryClient = useQueryClient()
const route = useRoute()
const ui = useUiStore()
const isMobile = useIsMobile()
const navTarget = ref<HTMLElement | null>(null)
function syncNavTarget() {
  navTarget.value = import.meta.client ? document.getElementById('browser-section-nav') : null
}
onMounted(() => {
  syncNavTarget()
  void nextTick(syncNavTarget)
})
watch([isMobile, serverId], async () => {
  navTarget.value = null
  await nextTick()
  syncNavTarget()
})
const modes = [
  { value: 'cloud', label: 'Cloud', title: 'Cloud browser', icon: 'i-ph-cloud', to: '/browser' },
  { value: 'local', label: 'Local', title: 'Local browser', icon: 'i-ph-app-window', to: '/browser?mode=local' },
] as const
const mode = computed(() => route.query.mode === 'local' ? modes[1] : modes[0])
const cloud = computed(() => mode.value.value === 'cloud')
const cloudViewport = useTemplateRef('cloudViewport')
const viewId = import.meta.client ? crypto.randomUUID() : undefined
const runningAction = ref<'open' | 'pause' | null>(null)
const browserError = ref('')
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
    await cloudViewport.value?.settle()
    const size = action === 'open' ? cloudViewport.value?.measure() : undefined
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

function openBookmark(bookmark: BrowserBookmark) {
  ui.mobilePane = 'chat'
  void control('open', bookmark.url)
}

const profileOpen = ref(false)
const profileName = ref('')
const profileError = ref('')
const creatingProfile = ref(false)

function addProfile() {
  ui.mobilePane = 'chat'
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
  ui.mobilePane = 'chat'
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
    <LayoutPageHeader :title="mode.title" :icon="mode.icon">
      <template v-if="cloud" #actions>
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
      </template>
    </LayoutPageHeader>
    <Teleport v-if="serverId && navTarget" :to="navTarget">
      <nav aria-label="Browser views" class="space-y-4">
        <ul class="px-2">
          <li v-for="option in modes" :key="option.value">
            <LayoutNavRow :to="option.to" :active="mode.value === option.value">
              <template #leading><UIcon :name="option.icon" class="size-[18px] shrink-0 text-dimmed" /></template>
              {{ option.label }}
            </LayoutNavRow>
          </li>
        </ul>
        <template v-if="cloud">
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
                  :disabled="!!runningAction || profileUnavailable"
                  @click="openBookmark(bookmark)"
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
          <LayoutNavSection
            label="Profiles" collapse-key="browser:profiles"
            :create-label="!runningAction && !profilesQ.isPending.value && !profilesQ.isError.value ? 'Add browser profile' : undefined"
            @create="addProfile"
          >
            <LayoutSkeleton v-if="profilesQ.isPending.value" variant="nav" :rows="1" />
            <LayoutLoadError v-else-if="profilesQ.isError.value" inline message="Profiles did not load." :retry="profilesQ.refetch" />
            <ul>
              <li v-for="profile in profiles" :key="profile.id">
                <LayoutNavRow
                  :active="profile.id === activeProfile.id"
                  :aria-pressed="profile.id === activeProfile.id"
                  :disabled="!!runningAction || profilesQ.isPending.value"
                  @click="selectProfile(profile)"
                >
                  <template #leading><UIcon name="i-ph-user" class="size-[18px] shrink-0 text-dimmed" /></template>
                  {{ profile.name }}
                </LayoutNavRow>
              </li>
            </ul>
          </LayoutNavSection>
        </template>
      </nav>
    </Teleport>
    <BrowserCloudViewport
      v-show="cloud" ref="cloudViewport"
      :profile-id="activeProfile.id" :view-id="viewId" :viewer="viewer"
      :error="browserError" :busy="!!runningAction" :visible="cloud"
    >
      <LayoutEmptyState
        class="flex-1" icon="i-ph-globe" title="Open your browser"
        description="Start with a shared bookmark or open a blank page. Your sign-ins stay in your own profile."
      />
    </BrowserCloudViewport>
    <LayoutEmptyState
      v-if="!cloud" class="flex-1" icon="i-ph-app-window" title="Coming to native apps"
      description="Local browsing will be available in Zugoid for macOS and Windows."
    />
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
