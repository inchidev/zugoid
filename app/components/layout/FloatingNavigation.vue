<script setup lang="ts">
import { onMounted, ref, shallowRef } from 'vue'
import { triggerHaptic } from '~/utils/haptics'

const props = defineProps<{
  open: boolean
  aboveComposer: boolean
  keyboardHeight: number | null
  canBack: boolean
  canForward: boolean
  canDismiss: boolean
}>()
const emit = defineEmits<{
  toggle: []
  back: []
  forward: []
  dismiss: []
}>()
const side = defineModel<'left' | 'right'>('side', { required: true })
const height = defineModel<number>('height', { required: true })
const showZugoid = useShowZugoid()
const layer = ref<HTMLElement | null>(null)
const bounds = ref<HTMLElement | null>(null)
const dragPosition = shallowRef<{ x: number; y: number }>()
let press: {
  id: number
  x: number
  y: number
  grabX: number
  grabY: number
  maxX: number
  maxY: number
  time: number
  repositioning: boolean
} | undefined
let moved = false
const swipeThreshold = 28
const dragDelay = 280
const touchSlop = 8

onMounted(() => layer.value?.showPopover?.())

function clamp(value: number, max: number) {
  return Math.min(Math.max(0, value), max)
}

function start(event: PointerEvent) {
  if (!event.isPrimary || event.button !== 0 || !bounds.value) return
  const button = event.currentTarget as HTMLButtonElement
  const area = bounds.value.getBoundingClientRect()
  const rect = button.getBoundingClientRect()
  button.setPointerCapture(event.pointerId)
  press = {
    id: event.pointerId,
    x: event.clientX,
    y: event.clientY,
    grabX: event.clientX - rect.left + area.left,
    grabY: event.clientY - rect.top + area.top,
    maxX: Math.max(0, area.width - rect.width),
    maxY: Math.max(0, area.height - rect.height),
    time: event.timeStamp,
    repositioning: false,
  }
  moved = false
}

function action(dx: number, dy: number) {
  if (dy >= swipeThreshold && dy > Math.abs(dx) * 1.25 && props.canDismiss) return 'dismiss'
  if (Math.abs(dx) < swipeThreshold || Math.abs(dx) <= Math.abs(dy) * 1.25) return
  if (dx > 0 && props.canBack) return 'back'
  if (dx < 0 && props.canForward) return 'forward'
}

function move(event: PointerEvent) {
  if (!press || press.id !== event.pointerId) return
  const dx = event.clientX - press.x
  const dy = event.clientY - press.y
  if (!moved && Math.hypot(dx, dy) <= touchSlop) return
  if (!moved) {
    press.repositioning = event.timeStamp - press.time >= dragDelay
    moved = true
  }
  // A long drag across the screen moves the dock. A quick flick still navigates.
  press.repositioning ||= Math.abs(dx) >= Math.max(64, press.maxX / 4)
  dragPosition.value = {
    x: clamp(event.clientX - press.grabX, press.maxX),
    y: clamp(event.clientY - press.grabY, press.maxY),
  }
}

function reset(event: PointerEvent) {
  if (press?.id !== event.pointerId) return
  press = undefined
  dragPosition.value = undefined
}

function finish(event: PointerEvent) {
  if (!press || press.id !== event.pointerId) return
  move(event)
  const position = dragPosition.value
  if (position) {
    const next = press.repositioning ? undefined : action(event.clientX - press.x, event.clientY - press.y)
    if (next === 'back') emit('back')
    else if (next === 'forward') emit('forward')
    else if (next === 'dismiss') emit('dismiss')
    else {
      side.value = position.x < press.maxX / 2 ? 'left' : 'right'
      if (press.maxY > 0) height.value = position.y / press.maxY
    }
    triggerHaptic('selection')
  }
  reset(event)
}

function activate(event: MouseEvent) {
  if (moved && event.detail !== 0) return
  triggerHaptic('light')
  emit('toggle')
}
</script>

<template>
  <Teleport to="body">
    <div
      ref="layer"
      popover="manual"
      class="floating-navigation-layer pointer-events-none fixed inset-x-0 top-0 m-0 h-dvh w-full max-w-none overflow-visible border-0 bg-transparent p-0"
      :style="keyboardHeight ? { height: `${keyboardHeight}px` } : undefined"
    >
      <div ref="bounds" class="floating-navigation-bounds absolute">
        <button
          type="button"
          class="floating-navigation-button pointer-events-auto absolute flex touch-none select-none items-center justify-center rounded-full border border-default bg-elevated text-highlighted shadow-lg outline-none focus-visible:ring-2 focus-visible:ring-primary"
          :class="!dragPosition && (side === 'left' ? 'left-0' : 'right-0')"
          :style="dragPosition ? { left: `${dragPosition.x}px`, top: `${dragPosition.y}px` } : {
            top: height >= 0 ? `calc((100% - var(--floating-button-size)) * ${clamp(height, 1)})` : undefined,
            bottom: height < 0 ? (aboveComposer ? 'var(--floating-composer-gap)' : '0') : undefined,
          }"
          :aria-label="open ? 'Close navigation menu' : 'Open navigation menu'"
          aria-controls="channel-navigation"
          :aria-expanded="open"
          @pointerdown.stop.prevent="start"
          @pointermove="move"
          @pointerup="finish"
          @pointercancel="reset"
          @lostpointercapture="reset"
          @contextmenu.prevent
          @click.stop="activate"
        >
          <UIcon v-if="open" name="i-ph-x" class="size-5" aria-hidden="true" />
          <BrandLogo v-else-if="showZugoid" size="md" alt="" />
          <UIcon v-else name="i-ph-list" class="size-5" aria-hidden="true" />
        </button>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.floating-navigation-layer {
  /* The manual popover enters the browser's top layer. This also covers browsers without it. */
  z-index: 2147483647;
  max-height: none;
  bottom: auto;
}
.floating-navigation-layer::backdrop { display: none; }
.floating-navigation-bounds {
  --floating-button-size: 3rem;
  --floating-bottom: max(1rem, var(--df-safe-area-bottom));
  --floating-composer-gap: clamp(0px, calc(var(--df-safe-area-bottom) + 4.75rem - var(--floating-bottom)), calc(100% - var(--floating-button-size)));
  top: max(.75rem, var(--df-safe-area-top));
  right: max(.75rem, env(safe-area-inset-right, 0px));
  bottom: var(--floating-bottom);
  left: max(.75rem, env(safe-area-inset-left, 0px));
}
.floating-navigation-button {
  width: var(--floating-button-size);
  height: var(--floating-button-size);
  -webkit-touch-callout: none;
}
</style>
