<script setup lang="ts">
import { coverGradientCss, ITEM_COVER_GRADIENTS, type DataItem, type ItemAttachmentDTO } from '~~/shared/data-items'

const props = withDefaults(defineProps<{
  item: DataItem
  writable: boolean
  saveDraft: () => Promise<boolean>
  showWidthToggle?: boolean
}>(), { showWidthToggle: true })

const emit = defineEmits<{ updated: [item: DataItem] }>()

const { api, serverUrl } = useApi()
const toast = useToast()
const iconOpen = ref(false)
const coverOpen = ref(false)
const mediaPickerOpen = ref(false)
const busy = ref(false)

const gradientCss = computed(() => coverGradientCss(props.item.cover))
const coverImageUrl = computed(() => props.item.cover && !gradientCss.value ? serverUrl(props.item.cover) : null)

async function patchAppearance(patch: Partial<Pick<DataItem, 'icon' | 'cover' | 'fullWidth'>>, label: string) {
  if (busy.value || !props.writable) return
  busy.value = true
  try {
    if (!(await props.saveDraft())) return
    await nextTick()
    const result = await api<{ item: DataItem }>(`/api/items/${props.item.id}`, {
      method: 'PATCH',
      body: { version: props.item.version, ...patch },
    })
    emit('updated', result.item)
    iconOpen.value = false
    coverOpen.value = false
  }
  catch (cause) {
    toast.add({ title: `Could not update ${label}`, description: errorMessage(cause), color: 'error' })
  }
  finally {
    busy.value = false
  }
}

function setIcon(icon: string | null) {
  if (icon === props.item.icon) { iconOpen.value = false; return }
  void patchAppearance({ icon }, 'page icon')
}

function setCover(cover: string | null) {
  if (cover === props.item.cover) { coverOpen.value = false; return }
  void patchAppearance({ cover }, 'page cover')
}

function onPickCoverMedia(attachment: ItemAttachmentDTO) {
  void patchAppearance({ cover: attachment.url }, 'page cover')
}

function toggleFullWidth() {
  void patchAppearance({ fullWidth: !props.item.fullWidth }, 'page width')
}
</script>

<template>
  <div class="group/appearance">
    <!-- Full-bleed Notion-style Cover -->
    <div
      v-if="item.cover"
      class="group/cover relative mb-5 h-44 w-full overflow-hidden rounded-xl border border-default sm:h-52"
      :style="gradientCss ? { background: gradientCss } : undefined"
    >
      <img
        v-if="coverImageUrl"
        :src="coverImageUrl"
        alt=""
        class="size-full object-cover"
      >
      <div
        v-if="writable"
        class="absolute end-3 top-3 flex items-center gap-1 opacity-0 transition-opacity group-hover/cover:opacity-100 focus-within:opacity-100 pointer-coarse:opacity-100"
      >
        <UButton label="Change cover" icon="i-ph-image" size="xs" color="neutral" variant="solid" @click="coverOpen = true" />
        <UButton icon="i-ph-x" aria-label="Remove cover" size="xs" color="neutral" variant="solid" @click="setCover(null)" />
      </div>
    </div>

    <!-- Icon + Subtle Notion hover controls -->
    <div class="mb-2 flex flex-wrap items-center gap-2">
      <UPopover v-if="writable && item.icon" v-model:open="iconOpen" :content="{ align: 'start', sideOffset: 4 }">
        <button
          type="button"
          class="flex size-12 items-center justify-center rounded-lg text-4xl transition-colors hover:bg-elevated"
          aria-label="Change page icon"
        >
          {{ item.icon }}
        </button>
        <template #content>
          <fieldset :disabled="busy" class="min-w-0" aria-label="Page icon">
            <EmojiPicker @select="setIcon">
              <template #actions>
                <UButton label="Remove icon" icon="i-ph-x" size="xs" color="neutral" variant="ghost" class="ml-auto shrink-0" @click="setIcon(null)" />
              </template>
            </EmojiPicker>
          </fieldset>
        </template>
      </UPopover>
      <span v-else-if="item.icon" class="text-4xl">{{ item.icon }}</span>

      <div
        v-if="writable"
        class="flex flex-wrap items-center gap-1 transition-opacity"
        :class="item.icon || item.cover ? 'opacity-60 hover:opacity-100 group-hover/appearance:opacity-100 focus-within:opacity-100' : 'opacity-70 hover:opacity-100'"
      >
        <UPopover v-if="!item.icon" v-model:open="iconOpen" :content="{ align: 'start', sideOffset: 4 }">
          <UButton label="Add icon" icon="i-ph-smiley" size="xs" color="neutral" variant="ghost" :loading="busy" />
          <template #content>
            <fieldset :disabled="busy" class="min-w-0" aria-label="Page icon">
              <EmojiPicker @select="setIcon" />
            </fieldset>
          </template>
        </UPopover>

        <UPopover v-model:open="coverOpen" :content="{ align: 'start', sideOffset: 4 }">
          <UButton v-if="!item.cover" label="Add cover" icon="i-ph-image" size="xs" color="neutral" variant="ghost" :loading="busy" />
          <template #content>
            <div class="w-72 space-y-3 p-3">
              <div class="flex items-center justify-between">
                <span class="text-xs font-medium text-muted">Cover</span>
                <UButton v-if="item.cover" label="Remove" size="xs" color="neutral" variant="ghost" @click="setCover(null)" />
              </div>
              <div class="grid grid-cols-3 gap-2">
                <button
                  v-for="preset in ITEM_COVER_GRADIENTS"
                  :key="preset.id"
                  type="button"
                  class="h-12 rounded-md border border-default transition-transform hover:scale-105"
                  :class="item.cover === preset.id ? 'ring-2 ring-primary' : ''"
                  :style="{ background: preset.css }"
                  :title="preset.label"
                  @click="setCover(preset.id)"
                />
              </div>
              <UButton
                block
                size="xs"
                color="neutral"
                variant="soft"
                icon="i-ph-upload-simple"
                label="Upload or choose from Media"
                @click="coverOpen = false; mediaPickerOpen = true"
              />
            </div>
          </template>
        </UPopover>

        <UButton
          v-if="showWidthToggle"
          :label="item.fullWidth ? 'Standard width' : 'Full width'"
          :icon="item.fullWidth ? 'i-ph-arrows-in-line-horizontal' : 'i-ph-arrows-out-line-horizontal'"
          size="xs"
          color="neutral"
          variant="ghost"
          :loading="busy"
          @click="toggleFullWidth"
        />
      </div>
    </div>

    <DataMediaPicker
      v-if="writable"
      v-model:open="mediaPickerOpen"
      :item-id="item.id"
      images-only
      title="Choose cover image"
      @select="onPickCoverMedia"
    />
  </div>
</template>
