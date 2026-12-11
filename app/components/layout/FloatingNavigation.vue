<script setup lang="ts">
import { triggerHaptic } from '~/utils/haptics'

const props = defineProps<{
  open: boolean
  side: 'left' | 'right'
  aboveComposer: boolean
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
const showZugoid = useShowZugoid()
const offset = ref({ x: 0, y: 0 })
let press: { id: number; x: number; y: number; vibrated: boolean } | undefined
let moved = false
const threshold = 28

function start(event: PointerEvent) {
  if (!event.isPrimary || event.button !== 0) return
  const button = event.currentTarget as HTMLButtonElement
  button.setPointerCapture(event.pointerId)
  press = { id: event.pointerId, x: event.clientX, y: event.clientY, vibrated: false }
  moved = false
}

function action(dx: number, dy: number) {
  if (dy >= threshold && dy > Math.abs(dx) * 1.25 && props.canDismiss) return 'dismiss'
  if (Math.abs(dx) < threshold || Math.abs(dx) <= Math.abs(dy) * 1.25) return
  if (dx > 0 && props.canBack) return 'back'
  if (dx < 0 && props.canForward) return 'forward'
}

function move(event: PointerEvent) {
  if (!press || press.id !== event.pointerId) return
  const dx = event.clientX - press.x
  const dy = event.clientY - press.y
  if (Math.hypot(dx, dy) > 8) moved = true
  offset.value = { x: Math.max(-24, Math.min(24, dx / 2)), y: Math.max(0, Math.min(24, dy / 2)) }
  if (!press.vibrated && action(dx, dy)) {
    press.vibrated = true
    triggerHaptic('selection')
  }
}

function reset() {
  press = undefined
  offset.value = { x: 0, y: 0 }
}

function finish(event: PointerEvent) {
  if (!press || press.id !== event.pointerId) return
  const next = action(event.clientX - press.x, event.clientY - press.y)
  if (next) {
    moved = true
    if (!press.vibrated) triggerHaptic('selection')
    if (next === 'back') emit('back')
    else if (next === 'forward') emit('forward')
    else emit('dismiss')
  }
  reset()
}

function activate(event: MouseEvent) {
  if (moved && event.detail !== 0) return
  triggerHaptic('light')
  emit('toggle')
}
</script>

<template>
  <button
    type="button"
    class="absolute z-40 flex size-12 touch-none select-none items-center justify-center rounded-full border border-default bg-elevated text-highlighted shadow-lg outline-none focus-visible:ring-2 focus-visible:ring-primary motion-safe:transition-transform active:transition-none md:hidden"
    :class="side === 'left' ? 'left-3' : 'right-3'"
    :style="{
      bottom: aboveComposer ? 'calc(var(--df-safe-area-bottom) + 4.75rem)' : 'max(1rem, var(--df-safe-area-bottom))',
      transform: `translate(${offset.x}px, ${offset.y}px)`,
    }"
    :aria-label="open ? 'Close navigation menu' : 'Open navigation menu'"
    aria-controls="channel-navigation"
    :aria-expanded="open"
    @pointerdown="start"
    @pointermove="move"
    @pointerup="finish"
    @pointercancel="reset"
    @lostpointercapture="reset"
    @click="activate"
  >
    <UIcon v-if="open" name="i-ph-x" class="size-5" aria-hidden="true" />
    <BrandLogo v-else-if="showZugoid" size="md" alt="" />
    <UIcon v-else name="i-ph-list" class="size-5" aria-hidden="true" />
  </button>
</template>
