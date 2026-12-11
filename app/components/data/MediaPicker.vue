<script setup lang="ts">
import { useInfiniteQuery } from '@tanstack/vue-query'
import { formatBytes } from '~~/shared/format'
import { isVideoType, type MediaItemDTO, type MediaPageDTO } from '~~/shared/media'
import type { ItemAttachmentDTO } from '~~/shared/data-items'
import { uploadFileForItem } from '~/utils/item-file-upload'

const props = withDefaults(defineProps<{
  itemId: string
  /** Restrict picker/uploads to images only (e.g. cover or image block). */
  imagesOnly?: boolean
  title?: string
}>(), { imagesOnly: false, title: 'Add media' })

const open = defineModel<boolean>('open', { default: false })
const emit = defineEmits<{ select: [attachment: ItemAttachmentDTO] }>()

const { api, serverUrl } = useApi()
const { serverId } = useServer()
const toast = useToast()

type Tab = 'upload' | 'space' | 'mine' | 'chats' | 'data'
const tab = ref<Tab>('upload')
const busy = ref(false)
const fileInput = ref<HTMLInputElement | null>(null)
const dragOver = ref(false)

const mediaSource = computed<'mine' | 'space' | 'chats' | 'data' | null>(() => tab.value === 'upload' ? null : tab.value)
const mediaQ = useInfiniteQuery({
  queryKey: computed(() => ['media-picker', serverId.value, mediaSource.value]),
  initialPageParam: undefined as string | undefined,
  queryFn: ({ pageParam }) => api<MediaPageDTO>('/api/media', { query: { source: mediaSource.value!, cursor: pageParam } }),
  getNextPageParam: last => last.nextCursor ?? undefined,
  enabled: computed(() => open.value && Boolean(mediaSource.value && serverId.value)),
})

const items = computed(() => {
  const all = mediaQ.data.value?.pages.flatMap(page => page.items) ?? []
  return props.imagesOnly ? all.filter(item => item.contentType.startsWith('image/')) : all
})

const tabItems = [
  { label: 'Upload', value: 'upload', icon: 'i-ph-upload-simple' },
  { label: 'Shared in Space', value: 'space', icon: 'i-ph-users-three' },
  { label: 'My library', value: 'mine', icon: 'i-ph-images' },
  { label: 'From chats', value: 'chats', icon: 'i-ph-chat-circle' },
  { label: 'From Data', value: 'data', icon: 'i-ph-stack' },
]

async function handleFiles(files: FileList | File[] | null | undefined) {
  const list = [...(files ?? [])].filter(file => !props.imagesOnly || file.type.startsWith('image/'))
  if (!list.length || busy.value) return
  busy.value = true
  try {
    for (const file of list) {
      const attachment = await uploadFileForItem(api, props.itemId, file)
      emit('select', attachment)
    }
    open.value = false
  }
  catch (error) {
    toast.add({ title: 'Upload failed', description: errorMessage(error), color: 'error' })
  }
  finally {
    busy.value = false
  }
}

function onInputChange(event: Event) {
  const input = event.target as HTMLInputElement
  void handleFiles(input.files)
  input.value = ''
}

function onDrop(event: DragEvent) {
  dragOver.value = false
  void handleFiles(event.dataTransfer?.files)
}

async function pickExisting(media: MediaItemDTO) {
  if (busy.value) return
  busy.value = true
  try {
    let attachment: ItemAttachmentDTO
    if (tab.value === 'data') {
      // Already an item_attachment — if it belongs to this item reuse directly, otherwise copy via fetch/upload?
      // Re-fetching via file URL and uploading ensures clean ownership when reused across items.
      if (media.item?.id === props.itemId) {
        attachment = {
          id: media.id,
          itemId: props.itemId,
          filename: media.filename,
          contentType: media.contentType,
          sizeBytes: media.sizeBytes,
          width: media.width,
          height: media.height,
          url: media.url,
          thumbUrl: media.thumbUrl,
          createdAt: media.takenAt,
        }
      }
      else {
        const response = await fetch(serverUrl(media.url), { credentials: 'include' })
        if (!response.ok) throw new Error('Could not copy file')
        const blob = await response.blob()
        attachment = await uploadFileForItem(api, props.itemId, new File([blob], media.filename, { type: media.contentType }))
      }
    }
    else if (tab.value === 'chats') {
      const result = await api<{ attachment: ItemAttachmentDTO }>(`/api/items/${encodeURIComponent(props.itemId)}/files/from-media`, {
        method: 'POST',
        body: { chatAttachmentId: media.id },
      })
      attachment = result.attachment
    }
    else {
      const result = await api<{ attachment: ItemAttachmentDTO }>(`/api/items/${encodeURIComponent(props.itemId)}/files/from-media`, {
        method: 'POST',
        body: { mediaId: media.id },
      })
      attachment = result.attachment
    }
    emit('select', attachment)
    open.value = false
  }
  catch (error) {
    toast.add({ title: 'Could not attach media', description: errorMessage(error), color: 'error' })
  }
  finally {
    busy.value = false
  }
}
</script>

<template>
  <UModal v-model:open="open" :title="title" :ui="{ content: 'sm:max-w-2xl' }">
    <template #body>
      <div class="space-y-4">
        <div class="flex flex-wrap gap-1 border-b border-default pb-2">
          <UButton
            v-for="item in tabItems"
            :key="item.value"
            :label="item.label"
            :icon="item.icon"
            size="xs"
            :color="tab === item.value ? 'primary' : 'neutral'"
            :variant="tab === item.value ? 'soft' : 'ghost'"
            @click="tab = item.value as Tab"
          />
        </div>

        <div
          v-if="tab === 'upload'"
          class="flex flex-col items-center justify-center rounded-lg border-2 border-dashed p-10 text-center transition-colors"
          :class="dragOver ? 'border-primary bg-primary/5' : 'border-default bg-muted/20'"
          @dragover.prevent="dragOver = true"
          @dragleave="dragOver = false"
          @drop.prevent="onDrop"
        >
          <UIcon name="i-ph-cloud-arrow-up" class="mb-3 size-10 text-muted" />
          <p class="text-sm font-medium text-highlighted">
            {{ imagesOnly ? 'Drop an image here, or choose from your device' : 'Drop files or images here, or choose from your device' }}
          </p>
          <p class="mt-1 text-xs text-muted">Stored on this Server with this page's access rules. Up to 50 MB.</p>
          <UButton
            class="mt-4"
            :label="imagesOnly ? 'Choose image' : 'Choose file'"
            icon="i-ph-upload-simple"
            :loading="busy"
            @click="fileInput?.click()"
          />
          <input
            ref="fileInput"
            type="file"
            :accept="imagesOnly ? 'image/*' : undefined"
            class="hidden"
            @change="onInputChange"
          >
        </div>

        <div v-else class="min-h-64">
          <LayoutSkeleton v-if="mediaQ.isPending.value" variant="cards" :rows="3" />
          <LayoutLoadError v-else-if="mediaQ.error.value" inline message="Media did not load." :retry="() => mediaQ.refetch()" />
          <LayoutEmptyState
            v-else-if="!items.length"
            icon="i-ph-images"
            title="Nothing here yet"
            description="Upload a file or choose another library tab."
          />
          <template v-else>
            <p v-if="tab === 'mine'" class="mb-2 text-xs text-muted">
              Choosing a photo from My library copies it onto this page so everyone who can open this page sees it, while keeping your original private.
            </p>
            <ul class="grid max-h-96 grid-cols-3 gap-2 overflow-y-auto sm:grid-cols-4">
              <li v-for="media in items" :key="media.id">
                <button
                  type="button"
                  :disabled="busy"
                  class="group relative block aspect-square w-full overflow-hidden rounded-md border border-default bg-muted text-start hover:ring-2 hover:ring-primary disabled:opacity-50"
                  :title="`${media.filename} (${formatBytes(media.sizeBytes)})`"
                  @click="pickExisting(media)"
                >
                  <img
                    v-if="media.thumbUrl || !isVideoType(media.contentType)"
                    :src="serverUrl(media.thumbUrl ?? media.url)"
                    :alt="media.filename"
                    loading="lazy"
                    class="size-full object-cover transition-transform group-hover:scale-105"
                  >
                  <span v-else class="flex size-full items-center justify-center">
                    <UIcon name="i-ph-film-strip" class="size-8 text-dimmed" />
                  </span>
                  <span class="absolute inset-x-0 bottom-0 truncate bg-black/60 px-1.5 py-0.5 text-[10px] text-white opacity-0 transition-opacity group-hover:opacity-100">
                    {{ media.filename }}
                  </span>
                </button>
              </li>
            </ul>
            <div v-if="mediaQ.hasNextPage.value" class="mt-3 flex justify-center">
              <UButton
                label="Load more"
                size="xs"
                color="neutral"
                variant="soft"
                :loading="mediaQ.isFetchingNextPage.value"
                @click="mediaQ.fetchNextPage()"
              />
            </div>
          </template>
        </div>
      </div>
    </template>
  </UModal>
</template>
