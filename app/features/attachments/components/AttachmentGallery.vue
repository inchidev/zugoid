<script setup lang="ts">
import { onKeyStroke } from '@vueuse/core'
import { useIsMobile } from '~/composables/useIsMobile'
import type { AttachmentDTO } from '~~/shared/types'
import { formatBytes } from '~~/shared/format'
import AudioPlayer from './AudioPlayer.vue'
import AudioTranscript from './AudioTranscript.vue'

const props = defineProps<{
  attachments: AttachmentDTO[]
}>()
const { serverUrl } = useApi()
const isMobile = useIsMobile()

const images = computed(() => props.attachments.filter(attachment => attachment.contentType.startsWith('image/')))
// Consecutive images share a grid. Never move them past a document or media file.
const groups = computed(() => {
  const rows: { first: AttachmentDTO; images: AttachmentDTO[]; offset: number }[] = []
  let offset = 0
  for (const item of props.attachments) {
    const image = item.contentType.startsWith('image/')
    const previous = rows.at(-1)
    if (image && previous?.images.length) previous.images.push(item)
    else rows.push({ first: item, images: image ? [item] : [], offset })
    if (image) offset++
  }
  return rows
})
/** Telegram's round video message: square, and shown as a circle as Telegram shows it. */
const round = (attachment: AttachmentDTO) => Boolean(attachment.width && attachment.width === attachment.height)
const galleryOpen = ref(false)
const activeIndex = ref(0)
const activeImage = computed(() => images.value[activeIndex.value] ?? null)

function openImage(index: number) {
  activeIndex.value = index
  galleryOpen.value = true
}

function previous() {
  if (images.value.length < 2) return
  activeIndex.value = (activeIndex.value - 1 + images.value.length) % images.value.length
}

function next() {
  if (images.value.length < 2) return
  activeIndex.value = (activeIndex.value + 1) % images.value.length
}

onKeyStroke('ArrowLeft', (event) => {
  if (!galleryOpen.value) return
  event.preventDefault()
  previous()
})
onKeyStroke('ArrowRight', (event) => {
  if (!galleryOpen.value) return
  event.preventDefault()
  next()
})
</script>

<template>
  <div class="mt-2 flex max-w-2xl flex-col items-start gap-2">
    <template v-for="group in groups" :key="group.first.id">
      <div
        v-if="group.images.length"
        class="grid max-w-full gap-1 overflow-hidden rounded-lg"
        :class="group.images.length === 1 ? 'grid-cols-1' : 'grid-cols-2'"
      >
        <button
          v-for="(image, index) in group.images"
          :key="image.id"
          type="button"
          class="group/image min-w-0 overflow-hidden rounded-md bg-muted text-start focus-visible:outline-2 focus-visible:outline-primary"
          :class="group.images.length === 1 ? 'self-start' : 'aspect-square'"
          :aria-label="`Preview ${image.filename}`"
          @click="openImage(group.offset + index)"
        >
          <img
            :src="serverUrl(image.url)"
            :alt="image.filename"
            class="block max-w-full transition-opacity group-hover/image:opacity-90"
            :class="group.images.length === 1
              ? 'h-auto w-auto max-h-80 object-contain'
              : 'size-full object-cover'"
          >
        </button>
      </div>

      <video
        v-else-if="group.first.contentType.startsWith('video/')"
        :src="serverUrl(group.first.url)"
        :aria-label="group.first.filename"
        controls
        playsinline
        preload="metadata"
        class="block bg-muted"
        :class="round(group.first) ? 'size-56 rounded-full object-cover' : 'max-h-80 max-w-full rounded-md'"
      />

      <div
        v-else-if="group.first.contentType.startsWith('audio/')"
        class="w-full max-w-sm"
      >
        <AudioPlayer :src="serverUrl(group.first.url)" :label="group.first.filename" />
        <AudioTranscript :source="group.first.id" />
      </div>

      <ULink
        v-else
        :to="serverUrl(group.first.url)"
        target="_blank"
        class="inline-flex max-w-full items-center gap-2 rounded-md bg-muted px-3 py-2 text-sm"
      >
        <UIcon name="i-ph-file" class="size-5 shrink-0" />
        <span class="truncate">{{ group.first.filename }}</span>
        <span class="shrink-0 text-muted">{{ formatBytes(group.first.sizeBytes) }}</span>
      </ULink>
    </template>

    <UModal
      v-model:open="galleryOpen"
      :title="activeImage?.filename || 'Image preview'"
      :description="images.length > 1 ? `${activeIndex + 1} of ${images.length}` : undefined"
      :fullscreen="isMobile"
      :ui="isMobile
        ? {
          content: 'bg-black',
          header: 'pt-[max(1rem,var(--df-safe-area-top))]',
          close: 'top-[max(1rem,var(--df-safe-area-top))]',
          body: 'flex min-h-0 flex-1 p-0 sm:p-0',
          footer: 'pb-[max(1rem,var(--df-safe-area-bottom))]',
        }
        : { content: 'sm:max-w-5xl' }"
    >
      <template #body>
        <div v-if="activeImage" class="relative flex min-h-48 w-full items-center justify-center overflow-hidden" :class="isMobile ? 'h-full bg-black' : 'rounded-lg bg-black/30'">
          <img
            :src="serverUrl(activeImage.url)"
            :alt="activeImage.filename"
            class="block max-w-full object-contain"
            :class="isMobile ? 'h-full w-full' : 'h-auto w-auto max-h-[75vh]'"
          >
          <template v-if="images.length > 1">
            <UTooltip text="Previous image">
              <UButton
                icon="i-ph-caret-left"
                color="neutral"
                variant="solid"
                size="lg"
                square
                class="absolute start-3 top-1/2 -translate-y-1/2 rounded-full"
                aria-label="Previous image"
                @click="previous"
              />
            </UTooltip>
            <UTooltip text="Next image">
              <UButton
                icon="i-ph-caret-right"
                color="neutral"
                variant="solid"
                size="lg"
                square
                class="absolute end-3 top-1/2 -translate-y-1/2 rounded-full"
                aria-label="Next image"
                @click="next"
              />
            </UTooltip>
          </template>
        </div>
      </template>
      <template #footer>
        <div class="flex w-full items-center gap-2">
          <span v-if="images.length > 1" class="text-sm text-muted">{{ activeIndex + 1 }} / {{ images.length }}</span>
          <UButton
            v-if="activeImage"
            :to="serverUrl(activeImage.url)"
            target="_blank"
            icon="i-ph-arrow-square-out"
            label="Open original"
            color="neutral"
            variant="soft"
            class="ms-auto"
          />
        </div>
      </template>
    </UModal>
  </div>
</template>
