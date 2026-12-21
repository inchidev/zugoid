<script setup lang="ts">
import { computed, ref, shallowRef } from 'vue'
import { useSafeLocalStorage } from '~/composables/useSafeLocalStorage'

const props = defineProps<{ open: boolean; minimap: boolean; voiceAvailable?: boolean; voice?: boolean }>()
const emit = defineEmits<{ toggle: []; voice: [] }>()
const branded = useShowZugoid()
const bounds = ref<HTMLElement | null>(null)
type Dock = { edge: 'top' | 'bottom' | 'left' | 'right'; offset: number }
const dock = useSafeLocalStorage<Dock>('zugoid:desktop:zug', { edge: 'left', offset: 0 })
const drag = shallowRef<{ x: number; y: number }>()
let press: { id: number; x: number; y: number; dx: number; dy: number } | undefined
let moved = false

const position = computed(() => {
  if (drag.value) return { left: drag.value.x + 'px', top: drag.value.y + 'px' }
  const { edge, offset } = dock.value
  const along = `calc((100% - var(--zug-size)) * ${offset})`
  const extra = props.voiceAvailable && offset <= .5 ? '90px' : '0px'
  if (edge === 'top') return { top: '0px', left: `min(${along}, max(0px, 100% - var(--map-width) - var(--zug-size) - ${extra}))` }
  if (edge === 'right') return { right: '0px', top: `max(${along}, min(var(--map-height), 100% - var(--zug-size)))` }
  return edge === 'bottom' ? { bottom: '0px', left: along } : { left: '0px', top: along }
})

function start(event: PointerEvent) {
  if (!event.isPrimary || event.button !== 0) return
  const button = event.currentTarget as HTMLButtonElement
  const box = button.getBoundingClientRect()
  button.setPointerCapture(event.pointerId)
  moved = false
  press = { id: event.pointerId, x: event.clientX, y: event.clientY, dx: event.clientX - box.x, dy: event.clientY - box.y }
}

function move(event: PointerEvent) {
  if (!press || press.id !== event.pointerId || !bounds.value) return
  if (!moved && Math.hypot(event.clientX - press.x, event.clientY - press.y) < 5) return
  moved = true
  const area = bounds.value.getBoundingClientRect()
  const button = event.currentTarget as HTMLButtonElement
  const w = Math.max(1, area.width - button.offsetWidth)
  const h = Math.max(1, area.height - button.offsetHeight)
  drag.value = {
    x: Math.min(w, Math.max(0, event.clientX - area.x - press.dx)),
    y: Math.min(h, Math.max(0, event.clientY - area.y - press.dy)),
  }
  if (event.type !== 'pointerup') return
  const { x, y } = drag.value
  const nearest = Math.min(x, w - x, y, h - y)
  const edge = nearest === x ? 'left' : nearest === w - x ? 'right' : nearest === y ? 'top' : 'bottom'
  dock.value = { edge, offset: edge === 'top' || edge === 'bottom' ? x / w : y / h }
}

function end(event: PointerEvent) {
  if (press?.id !== event.pointerId) return
  if (event.type === 'pointerup') move(event)
  press = undefined
  drag.value = undefined
}
</script>

<template>
  <div ref="bounds" class="zug-area pointer-events-none relative mx-4 mb-3 min-h-0 flex-1" :class="{ 'has-map': minimap }">
    <button
      type="button"
      class="zug-button pointer-events-auto absolute grid cursor-grab touch-none place-items-center rounded-lg bg-default shadow-lg select-none hover:bg-elevated focus-visible:outline-2 focus-visible:outline-primary active:cursor-grabbing"
      :class="{ 'ring-2 ring-primary': open }"
      :style="position"
      :title="open ? 'Close My agent' : 'My agent · drag to move'"
      aria-label="My agent"
      aria-controls="global-right-panel"
      :aria-expanded="open"
      @pointerdown.stop="start"
      @pointermove="move"
      @pointerup="end"
      @pointercancel="end"
      @lostpointercapture="end"
      @click.stop="(!moved || !$event.detail) && emit('toggle')"
    >
      <BrandLogo v-if="branded" size="xl" alt="" />
      <UIcon v-else name="i-ph-sparkle" class="size-5" />
    </button>
    <div v-if="voiceAvailable && !drag" class="zug-button absolute" :style="position">
      <UButton
        class="pointer-events-auto absolute top-0 h-full rounded-lg shadow-lg"
        :class="[!voice && 'bg-default', dock.edge === 'right' || (dock.edge !== 'left' && dock.offset > .5) ? 'right-full mr-1' : 'left-full ml-1']"
        :color="voice ? 'primary' : 'neutral'" :variant="voice ? 'solid' : 'ghost'"
        :icon="voice ? 'i-ph-stop-fill' : 'i-ph-waveform'" :label="voice ? 'Stop' : 'Voice'"
        :aria-label="voice ? 'End voice session' : 'Talk to Zug'" :aria-pressed="voice"
        :title="voice ? 'End voice session' : 'Talk to Zug · Your browser may process speech online'"
        @click="emit('voice')"
      />
    </div>
  </div>
</template>

<style scoped>
.zug-area {
  --zug-size: 42px;
  --map-width: 0px;
  --map-height: 0px;
  margin-top: max(1rem, var(--df-section-rail-top));
}
.has-map { --map-width: 164px; --map-height: 116px; }
@media (max-width: 767px) {
  .has-map { --map-width: 108px; --map-height: 80px; }
}
.zug-button { width: var(--zug-size); height: var(--zug-size); }
</style>
