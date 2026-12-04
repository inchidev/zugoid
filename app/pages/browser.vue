<script setup lang="ts">
import { useQuery } from '@tanstack/vue-query'
import type { BrowserBookmark } from '~~/shared/browser'

definePageMeta({ layout: 'server', middleware: ['auth'] })

const { api } = useApi()
const { serverId } = useServer()
const { activeSpace } = useSpaces(serverId)
const modes = [
  { value: 'cloud', label: 'Cloud', icon: 'i-ph-cloud' },
  { value: 'local', label: 'Local', icon: 'i-ph-app-window' },
] as const
const mode = ref<(typeof modes)[number]['value']>('cloud')
const viewer = ref('')
const cloudPane = useTemplateRef('cloudPane')
const runningAction = ref<'open' | 'pause' | null>(null)
const browserError = ref('')
const paused = ref(false)
const bookmarksQ = useQuery({
  queryKey: computed(() => ['browser-bookmarks', serverId.value, activeSpace.value?.id]),
  enabled: computed(() => Boolean(serverId.value && activeSpace.value)),
  queryFn: () => api<{ bookmarks: BrowserBookmark[] }>('/api/browser/bookmarks'),
})
const bookmarks = computed(() => bookmarksQ.data.value?.bookmarks ?? [])

async function control(action: 'open' | 'pause', url?: string) {
  runningAction.value = action
  browserError.value = ''
  try {
    const viewport = action === 'open' && cloudPane.value
      ? {
          width: Math.min(2560, Math.max(640, cloudPane.value.clientWidth)),
          height: Math.min(1600, Math.max(480, cloudPane.value.clientHeight)),
        }
      : undefined
    const result = await api<{ state: 'running' | 'paused', viewer?: string }>('/api/browser/session', {
      method: 'POST', body: { action, ...(url ? { url } : {}), ...(viewport ? { viewport } : {}) },
    })
    paused.value = result.state === 'paused'
    viewer.value = result.viewer ?? ''
  } catch (cause) {
    browserError.value = errorMessage(cause)
  } finally {
    runningAction.value = null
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
          :label="paused ? 'Resume browser' : 'Open browser'" :loading="runningAction === 'open'" :disabled="!!runningAction"
          @click="control('open')"
        />
      </div>
    </header>
    <div class="flex min-h-0 flex-1 flex-col md:flex-row">
      <aside class="max-h-52 shrink-0 overflow-auto border-b border-default px-3 py-3 md:max-h-none md:w-56 md:border-e md:border-b-0" aria-label="Shared bookmarks">
        <div class="mb-2 flex items-center justify-between gap-2">
          <h2 class="text-sm font-medium">Shared bookmarks</h2>
          <UButton
            size="xs" color="neutral" variant="ghost" icon="i-ph-plus" aria-label="Add bookmark"
            :disabled="!activeSpace" @click="edit()"
          />
        </div>
        <p v-if="bookmarksQ.isError.value" class="px-1 text-xs text-error">Could not load bookmarks.</p>
        <p v-else-if="!bookmarks.length && !bookmarksQ.isPending.value" class="px-1 text-xs text-muted">No bookmarks in this Space yet.</p>
        <ul v-else class="space-y-0.5">
          <li v-for="bookmark in bookmarks" :key="bookmark.id" class="flex min-w-0 items-center gap-1">
            <UButton
              color="neutral" variant="ghost" icon="i-ph-bookmark-simple" class="min-w-0 flex-1 text-left"
              :title="bookmark.url" :disabled="mode === 'local' || !!runningAction"
              @click="control('open', bookmark.url)"
            >
              <span class="truncate">{{ bookmark.name }}</span>
            </UButton>
            <UButton
              v-if="bookmark.editable" size="xs" color="neutral" variant="ghost" icon="i-ph-pencil-simple"
              :aria-label="`Edit ${bookmark.name}`" @click="edit(bookmark)"
            />
          </li>
        </ul>
      </aside>
      <div v-show="mode === 'cloud'" ref="cloudPane" class="flex min-h-0 min-w-0 flex-1 flex-col">
        <UAlert v-if="browserError" class="m-3" color="error" :description="browserError" />
        <iframe
          v-if="viewer" :src="viewer" title="Cloud browser" class="min-h-0 w-full flex-1 border-0"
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
