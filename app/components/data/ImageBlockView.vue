<script setup lang="ts">
import { NodeViewWrapper, nodeViewProps } from '@tiptap/vue-3'

const props = defineProps(nodeViewProps)
const { serverUrl } = useApi()

const wrapperRef = ref<HTMLElement | null>(null)
const figureRef = ref<HTMLElement | null>(null)
const captionInput = ref<HTMLInputElement | null>(null)
const editingCaption = ref(false)
const resizing = ref(false)
const livePercent = ref<number | null>(null)

const editable = computed(() => Boolean(props.editor?.isEditable))
const src = computed(() => String(props.node.attrs.src || ''))
const resolvedSrc = computed(() => src.value ? serverUrl(src.value) : '')
const alt = computed(() => String(props.node.attrs.alt || ''))
const rawWidth = computed(() => String(props.node.attrs.width || ''))
const align = computed<'left' | 'center' | 'right'>(() => {
  const val = String(props.node.attrs.align || 'center')
  return val === 'left' || val === 'right' ? val : 'center'
})
const caption = computed(() => String(props.node.attrs.caption || ''))

const isFullWidth = computed(() => {
  const w = livePercent.value != null ? `${livePercent.value}%` : rawWidth.value
  return w === 'full' || w === '100%'
})

const boxStyle = computed<Record<string, string> | undefined>(() => {
  if (livePercent.value != null) return { width: `${livePercent.value}%` }
  if (!rawWidth.value) return undefined
  if (rawWidth.value === 'full' || rawWidth.value === '100%') return { width: '100%' }
  return { width: rawWidth.value }
})

const alignClass = computed(() => {
  if (isFullWidth.value) return 'justify-center'
  if (align.value === 'left') return 'justify-start'
  if (align.value === 'right') return 'justify-end'
  return 'justify-center'
})

function setWidth(width: string | null) {
  if (!editable.value) return
  props.updateAttributes({ width })
}

function setAlign(next: 'left' | 'center' | 'right') {
  if (!editable.value) return
  props.updateAttributes({ align: next })
}

function openCaption() {
  if (!editable.value) return
  editingCaption.value = true
  nextTick(() => captionInput.value?.focus())
}

function updateCaption(event: Event) {
  const value = (event.target as HTMLInputElement).value.slice(0, 300)
  props.updateAttributes({ caption: value || null })
}

function finishCaption() {
  editingCaption.value = false
}

function openLightbox() {
  if (!resolvedSrc.value) return
  wrapperRef.value?.dispatchEvent(new CustomEvent('zugoid:image-lightbox', {
    bubbles: true,
    detail: { src: resolvedSrc.value },
  }))
}

function onImageClick() {
  if (!editable.value) openLightbox()
}

function startResize(side: 'left' | 'right', event: PointerEvent) {
  if (!editable.value || event.button !== 0) return
  event.preventDefault()
  event.stopPropagation()
  const outer = wrapperRef.value
  const figure = figureRef.value
  if (!outer || !figure) return

  const outerWidth = outer.getBoundingClientRect().width
  if (outerWidth <= 0) return
  const startWidth = figure.getBoundingClientRect().width
  const startX = event.clientX
  const factor = align.value === 'center' ? 2 : 1
  const direction = side === 'right' ? 1 : -1

  resizing.value = true
  document.body.style.cursor = 'ew-resize'
  document.body.style.userSelect = 'none'

  const onMove = (moveEvent: PointerEvent) => {
    const delta = (moveEvent.clientX - startX) * direction * factor
    const nextPx = Math.max(outerWidth * 0.2, Math.min(outerWidth, startWidth + delta))
    let pct = Math.round((nextPx / outerWidth) * 100)
    if (pct >= 96) pct = 100
    livePercent.value = Math.max(20, Math.min(100, pct))
  }

  const onUp = () => {
    window.removeEventListener('pointermove', onMove)
    window.removeEventListener('pointerup', onUp)
    window.removeEventListener('pointercancel', onUp)
    document.body.style.cursor = ''
    document.body.style.userSelect = ''
    if (livePercent.value != null) {
      props.updateAttributes({ width: `${livePercent.value}%` })
    }
    resizing.value = false
    livePercent.value = null
  }

  window.addEventListener('pointermove', onMove)
  window.addEventListener('pointerup', onUp, { once: true })
  window.addEventListener('pointercancel', onUp, { once: true })
}
</script>

<template>
  <NodeViewWrapper
    as="div"
    class="notion-image-block my-4 flex w-full select-none"
    :class="alignClass"
  >
    <div ref="wrapperRef" class="flex w-full" :class="alignClass">
      <figure
        ref="figureRef"
        class="group/img relative max-w-full"
        :class="[
          rawWidth || livePercent != null ? '' : 'w-fit',
          selected ? 'rounded-lg ring-2 ring-primary ring-offset-2 ring-offset-default' : '',
        ]"
        :style="boxStyle"
      >
        <img
          data-notion-image
          :src="resolvedSrc"
          :alt="alt"
          draggable="false"
          class="block rounded-lg border border-default object-contain"
          :class="[
            rawWidth || livePercent != null ? 'w-full' : 'max-h-[70vh] max-w-full',
            editable ? 'cursor-default' : 'cursor-zoom-in',
          ]"
          @click="onImageClick"
          @dblclick.stop="openLightbox"
        >

        <!-- Live resize width badge -->
        <span
          v-if="resizing && livePercent != null"
          class="pointer-events-none absolute bottom-2 left-1/2 -translate-x-1/2 rounded-md bg-black/80 px-2 py-0.5 font-mono text-[11px] font-medium text-white shadow"
        >
          {{ livePercent === 100 ? 'Full width' : `${livePercent}%` }}
        </span>

        <!-- Notion-style Left & Right drag resize handles -->
        <button
          v-if="editable"
          type="button"
          aria-label="Resize image from left"
          class="absolute left-1.5 top-1/2 z-10 flex h-12 w-3 -translate-y-1/2 cursor-ew-resize items-center justify-center opacity-0 transition-opacity group-hover/img:opacity-100 focus-visible:opacity-100"
          :class="selected || resizing ? 'opacity-100' : ''"
          @pointerdown="startResize('left', $event)"
        >
          <span class="h-10 w-1.5 rounded-full border border-white/80 bg-black/65 shadow-sm" />
        </button>
        <button
          v-if="editable"
          type="button"
          aria-label="Resize image from right"
          class="absolute right-1.5 top-1/2 z-10 flex h-12 w-3 -translate-y-1/2 cursor-ew-resize items-center justify-center opacity-0 transition-opacity group-hover/img:opacity-100 focus-visible:opacity-100"
          :class="selected || resizing ? 'opacity-100' : ''"
          @pointerdown="startResize('right', $event)"
        >
          <span class="h-10 w-1.5 rounded-full border border-white/80 bg-black/65 shadow-sm" />
        </button>

        <!-- Notion-style floating top-right block toolbar -->
        <div
          class="absolute right-2 top-2 z-20 flex items-center gap-0.5 rounded-lg border border-white/15 bg-black/80 p-0.5 text-white shadow-lg backdrop-blur-md transition-opacity"
          :class="selected ? 'opacity-100' : 'opacity-0 group-hover/img:opacity-100 focus-within:opacity-100 pointer-coarse:opacity-100'"
          @mousedown.stop
        >
          <template v-if="editable">
            <button
              type="button"
              title="50% width"
              class="rounded px-1.5 py-1 text-[11px] font-medium transition-colors"
              :class="rawWidth === '50%' ? 'bg-white/20 text-white' : 'text-white/75 hover:bg-white/10 hover:text-white'"
              @click.stop="setWidth('50%')"
            >
              50%
            </button>
            <button
              type="button"
              title="75% width"
              class="rounded px-1.5 py-1 text-[11px] font-medium transition-colors"
              :class="rawWidth === '75%' ? 'bg-white/20 text-white' : 'text-white/75 hover:bg-white/10 hover:text-white'"
              @click.stop="setWidth('75%')"
            >
              75%
            </button>
            <button
              type="button"
              title="Full width"
              class="rounded px-1.5 py-1 text-[11px] font-medium transition-colors"
              :class="isFullWidth ? 'bg-white/20 text-white' : 'text-white/75 hover:bg-white/10 hover:text-white'"
              @click.stop="setWidth('100%')"
            >
              Full
            </button>

            <template v-if="!isFullWidth">
              <span class="mx-0.5 h-3.5 w-px bg-white/15" aria-hidden="true" />
              <button
                type="button"
                title="Align left"
                aria-label="Align left"
                class="flex size-6 items-center justify-center rounded transition-colors"
                :class="align === 'left' ? 'bg-white/20 text-white' : 'text-white/75 hover:bg-white/10 hover:text-white'"
                @click.stop="setAlign('left')"
              >
                <UIcon name="i-ph-text-align-left" class="size-3.5" />
              </button>
              <button
                type="button"
                title="Align center"
                aria-label="Align center"
                class="flex size-6 items-center justify-center rounded transition-colors"
                :class="align === 'center' ? 'bg-white/20 text-white' : 'text-white/75 hover:bg-white/10 hover:text-white'"
                @click.stop="setAlign('center')"
              >
                <UIcon name="i-ph-text-align-center" class="size-3.5" />
              </button>
              <button
                type="button"
                title="Align right"
                aria-label="Align right"
                class="flex size-6 items-center justify-center rounded transition-colors"
                :class="align === 'right' ? 'bg-white/20 text-white' : 'text-white/75 hover:bg-white/10 hover:text-white'"
                @click.stop="setAlign('right')"
              >
                <UIcon name="i-ph-text-align-right" class="size-3.5" />
              </button>
            </template>

            <span class="mx-0.5 h-3.5 w-px bg-white/15" aria-hidden="true" />
            <button
              type="button"
              title="Caption"
              aria-label="Edit caption"
              class="flex size-6 items-center justify-center rounded text-white/75 transition-colors hover:bg-white/10 hover:text-white"
              :class="caption || editingCaption ? 'bg-white/20 text-white' : ''"
              @click.stop="openCaption"
            >
              <UIcon name="i-ph-text-aa" class="size-3.5" />
            </button>
          </template>

          <button
            type="button"
            title="View full size"
            aria-label="View full size"
            class="flex size-6 items-center justify-center rounded text-white/75 transition-colors hover:bg-white/10 hover:text-white"
            @click.stop="openLightbox"
          >
            <UIcon name="i-ph-magnifying-glass-plus" class="size-3.5" />
          </button>
          <a
            :href="resolvedSrc"
            target="_blank"
            rel="noopener noreferrer"
            title="Open original"
            aria-label="Open original"
            class="flex size-6 items-center justify-center rounded text-white/75 transition-colors hover:bg-white/10 hover:text-white"
            @click.stop
          >
            <UIcon name="i-ph-arrow-square-out" class="size-3.5" />
          </a>

          <template v-if="editable">
            <span class="mx-0.5 h-3.5 w-px bg-white/15" aria-hidden="true" />
            <button
              type="button"
              title="Delete image"
              aria-label="Delete image"
              class="flex size-6 items-center justify-center rounded text-white/75 transition-colors hover:bg-red-500/30 hover:text-red-300"
              @click.stop="deleteNode()"
            >
              <UIcon name="i-ph-trash" class="size-3.5" />
            </button>
          </template>
        </div>

        <!-- Inline caption -->
        <figcaption v-if="editingCaption || caption" class="mt-1.5 text-center">
          <input
            v-if="editable && editingCaption"
            ref="captionInput"
            :value="caption"
            type="text"
            placeholder="Write a caption…"
            class="w-full bg-transparent text-center text-xs text-muted outline-none placeholder:text-dimmed"
            @input="updateCaption"
            @blur="finishCaption"
            @keydown.enter.prevent="finishCaption"
            @keydown.stop
            @mousedown.stop
          >
          <p
            v-else
            class="text-xs text-muted"
            :class="editable ? 'cursor-text hover:text-default' : ''"
            @click.stop="openCaption"
          >
            {{ caption }}
          </p>
        </figcaption>
      </figure>
    </div>
  </NodeViewWrapper>
</template>
