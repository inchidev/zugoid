<script setup lang="ts">
import ServerAvatar from '../../../packages/client-ui/ServerAvatar.vue'
import type { DropdownMenuItem } from '@nuxt/ui'
import { Permission } from '~~/shared/permissions'
import { serverNavigationSection, type ServerNavigationSection } from '~~/shared/server-navigation'
import type { ServerSectionLink, useServerSectionViews } from '~/composables/useServerSectionViews'
import { triggerHaptic } from '~/utils/haptics'

const props = defineProps<{
  serverId: string
  navigation: ReturnType<typeof useServerSectionViews>
  serverName: string
  serverIconUrl?: string
  serverItems: DropdownMenuItem[][]
  canOpenServerSettings: boolean
  open: boolean
  activeSection: ServerNavigationSection | null
  compactMenu?: boolean
}>()

const emit = defineEmits<{
  close: []
  selectResource: [navigates: boolean]
  'update:activeSection': [section: ServerNavigationSection]
}>()

const session = useSessionStore()
const live = useLiveStore()
const nav = useNavActions()
const commands = useCommandPalette()
const showZugoid = useShowZugoid()
const hasNativeSwitcher = import.meta.client ? Boolean(window.__ZUGOID_NATIVE_SHOW_SERVERS__) : false

const { views, can, showsTasks, showsFactory } = props.navigation
const visibleMenus = computed(() => props.compactMenu
  ? views.value.filter(item => serverNavigationSection(item.path) === props.activeSection)
  : views.value)
const deckEl = ref<HTMLElement | null>(null)
const activeIndex = ref(0)
let scrollFrame = 0
let programmaticTarget: number | null = null
let programmaticTimer: ReturnType<typeof setTimeout> | null = null

// Swipe down on the header to dismiss the menu smoothly.
let dismissTouch: { x: number; y: number } | null = null
const dismissOffsetY = ref(0)

function onDismissTouchStart(event: TouchEvent) {
  if (event.touches.length !== 1) return
  const touch = event.touches[0]!
  dismissTouch = { x: touch.clientX, y: touch.clientY }
}

function onDismissTouchMove(event: TouchEvent) {
  if (!dismissTouch || event.touches.length !== 1) return
  const touch = event.touches[0]!
  const dy = touch.clientY - dismissTouch.y
  const dx = Math.abs(touch.clientX - dismissTouch.x)
  if (dy > 8 && dy > dx * 1.2) {
    dismissOffsetY.value = Math.min(140, dy)
  }
  else if (dx > 16 && dismissOffsetY.value === 0) {
    dismissTouch = null
  }
}

function onDismissTouchEnd() {
  if (!dismissTouch) return
  const shouldClose = dismissOffsetY.value >= 48
  dismissTouch = null
  dismissOffsetY.value = 0
  if (shouldClose) {
    triggerHaptic('light')
    emit('close')
  }
}

function slideTitle(item: ServerSectionLink) {
  const section = serverNavigationSection(item.path)
  if (section === 'customers') return 'Mail & Customers'
  return item.label
}

function sectionOf(item: ServerSectionLink) {
  return serverNavigationSection(item.path)
}

function indexForSection(target: ServerNavigationSection | null) {
  if (!target) return 0
  const idx = views.value.findIndex(item => serverNavigationSection(item.path) === target)
  return idx >= 0 ? idx : 0
}

function clearProgrammaticTarget() {
  programmaticTarget = null
  if (programmaticTimer) {
    clearTimeout(programmaticTimer)
    programmaticTimer = null
  }
}

function scrollToSlide(index: number, behavior: ScrollBehavior = 'smooth') {
  const clamped = Math.max(0, Math.min(index, Math.max(0, views.value.length - 1)))
  activeIndex.value = clamped
  const deck = deckEl.value
  if (deck && deck.clientWidth > 0) {
    if (behavior === 'smooth') {
      clearProgrammaticTarget()
      programmaticTarget = clamped
      programmaticTimer = setTimeout(clearProgrammaticTarget, 450)
    }
    else {
      clearProgrammaticTarget()
    }
    deck.scrollTo({ left: clamped * deck.clientWidth, behavior })
  }
}

function onDeckScroll() {
  if (props.compactMenu || scrollFrame) return
  scrollFrame = requestAnimationFrame(() => {
    scrollFrame = 0
    const deck = deckEl.value
    if (!deck || !deck.clientWidth) return
    if (programmaticTarget !== null) {
      const targetLeft = programmaticTarget * deck.clientWidth
      if (Math.abs(deck.scrollLeft - targetLeft) < 2) {
        clearProgrammaticTarget()
      }
      return
    }
    const next = Math.round(deck.scrollLeft / deck.clientWidth)
    const clamped = Math.max(0, Math.min(next, Math.max(0, views.value.length - 1)))
    if (clamped !== activeIndex.value) {
      activeIndex.value = clamped
      triggerHaptic('selection')
      const item = views.value[clamped]
      const nextSection = item ? sectionOf(item) : null
      if (nextSection && nextSection !== props.activeSection) {
        emit('update:activeSection', nextSection)
      }
    }
  })
}

function onSlideClick(event: MouseEvent) {
  const navigates = event.target instanceof Element && Boolean(event.target.closest('a[href]'))
  if (navigates) triggerHaptic('selection')
  emit('selectResource', navigates)
}

function closeHub() {
  triggerHaptic('light')
  emit('close')
}

function openSearch() {
  triggerHaptic('selection')
  emit('close')
  void nextTick(() => commands.show())
}

function openAccountSettings() {
  triggerHaptic('selection')
  emit('close')
  void nextTick(() => nav.openUserSettings())
}

function openServerSettings() {
  triggerHaptic('selection')
  emit('close')
  void nextTick(() => nav.openServerSettings())
}

watch([() => props.open, () => props.compactMenu], async ([isOpen, compactMenu]) => {
  if (!isOpen) {
    clearProgrammaticTarget()
    dismissTouch = null
    dismissOffsetY.value = 0
    return
  }
  if (compactMenu) return
  const targetIndex = indexForSection(props.activeSection)
  activeIndex.value = targetIndex
  await nextTick()
  scrollToSlide(targetIndex, 'instant')
}, { immediate: true })

watch(() => props.activeSection, (nextSection) => {
  if (!props.open || props.compactMenu || !nextSection) return
  const targetIndex = indexForSection(nextSection)
  if (targetIndex !== activeIndex.value) {
    scrollToSlide(targetIndex, 'smooth')
  }
})

watch(() => views.value.length, (length) => {
  if (length > 0 && activeIndex.value >= length) activeIndex.value = length - 1
})

onBeforeUnmount(() => {
  if (scrollFrame) cancelAnimationFrame(scrollFrame)
  clearProgrammaticTarget()
})
</script>

<template>
  <div
    class="flex h-full min-h-0 w-full select-none flex-col bg-default dark:bg-black"
    :style="dismissOffsetY ? { transform: `translateY(${dismissOffsetY}px)`, transition: 'none' } : { transition: 'transform 180ms ease' }"
  >
    <!-- Top bar: .df-top-row already handles --df-safe-area-top cleanly. Swipe down here to close. -->
    <header
      class="df-top-row flex shrink-0 items-center gap-1.5 border-b border-default px-3"
      @touchstart.passive="onDismissTouchStart"
      @touchmove.passive="onDismissTouchMove"
      @touchend.passive="onDismissTouchEnd"
      @touchcancel.passive="onDismissTouchEnd"
    >
      <UButton
        v-if="compactMenu"
        icon="i-ph-x"
        color="neutral"
        variant="ghost"
        class="size-10 shrink-0 justify-center"
        aria-label="Close navigation"
        @click="closeHub"
      />
      <UDropdownMenu :items="serverItems" :ui="{ content: 'w-60' }">
        <button
          type="button"
          class="flex min-h-10 min-w-0 max-w-[65%] items-center gap-2 rounded-xl px-1.5 py-1 text-start hover:bg-elevated focus-visible:outline-2 focus-visible:outline-primary data-[state=open]:bg-accented"
          :aria-label="serverName ? `Server menu, ${serverName}` : 'Server menu'"
        >
          <UAvatar v-if="serverIconUrl" size="xs" :src="serverIconUrl" :alt="serverName" class="size-7 shrink-0 rounded-lg" />
          <ServerAvatar v-else-if="hasNativeSwitcher || !showZugoid" :name="serverName || 'Server'" class="size-7 shrink-0 rounded-lg bg-accented text-[11px]" />
          <BrandLogo v-else size="md" alt="" class="shrink-0" />
          <span class="min-w-0 truncate text-[15px] font-semibold text-highlighted">{{ serverName || 'Server' }}</span>
          <UIcon name="i-ph-caret-down" class="size-3.5 shrink-0 text-muted" aria-hidden="true" />
        </button>
      </UDropdownMenu>

      <div class="ms-auto flex shrink-0 items-center gap-0.5">
        <UButton
          icon="i-ph-magnifying-glass"
          color="neutral"
          variant="ghost"
          class="size-10 justify-center"
          aria-label="Search and commands"
          @click="openSearch"
        />
        <UButton
          v-if="canOpenServerSettings"
          icon="i-ph-sliders-horizontal"
          color="neutral"
          variant="ghost"
          class="size-10 justify-center"
          aria-label="Server settings"
          @click="openServerSettings"
        />
        <button
          type="button"
          class="flex size-10 items-center justify-center rounded-lg hover:bg-elevated focus-visible:outline-2 focus-visible:outline-primary"
          aria-label="Account settings"
          @click="openAccountSettings"
        >
          <UserAvatar v-if="session.user" :user="session.user" size="xs" />
          <UIcon v-else name="i-ph-user" class="size-5 text-muted" />
        </button>
        <UButton
          v-if="!compactMenu"
          icon="i-ph-x"
          color="neutral"
          variant="ghost"
          class="size-10 justify-center"
          aria-label="Close navigation"
          @click="closeHub"
        />
      </div>
    </header>

    <LayoutSpaceSwitcher :server-id="serverId" />

    <nav
      v-if="compactMenu"
      aria-label="Sections"
      tabindex="-1"
      data-nav-heading
      class="grid max-h-[40dvh] shrink-0 grid-cols-3 gap-1 overflow-y-auto overscroll-contain border-b border-default p-2 outline-none"
    >
      <NuxtLink
        v-for="item in views"
        :key="item.path"
        :to="item.to"
        :aria-current="sectionOf(item) === activeSection ? 'page' : undefined"
        class="flex min-h-12 items-center gap-1.5 rounded-lg px-2 text-xs font-medium focus-visible:outline-2 focus-visible:outline-primary"
        :class="sectionOf(item) === activeSection ? 'bg-accented text-highlighted' : 'text-default hover:bg-elevated'"
        @click="triggerHaptic('selection'); emit('close')"
      >
        <UIcon :name="item.icon" class="size-4 shrink-0" aria-hidden="true" />
        <span class="min-w-0 flex-1 break-words">{{ item.label }}</span>
        <span v-if="item.count || item.dot" class="size-1.5 shrink-0 rounded-full bg-error" aria-hidden="true" />
      </NuxtLink>
    </nav>

    <!-- Horizontal swipeable section menus synced with the single bottom navigation bar -->
    <div
      ref="deckEl"
      class="flex min-h-0 flex-1"
      :class="compactMenu ? 'overflow-hidden' : 'snap-x snap-mandatory overflow-x-auto overflow-y-hidden [scrollbar-width:none]'"
      aria-label="Section menus"
      @scroll.passive="onDeckScroll"
      @scrollend="clearProgrammaticTarget"
    >
      <section
        v-for="item in visibleMenus"
        :key="item.path"
        class="flex h-full w-full shrink-0 snap-start flex-col overflow-hidden"
        :aria-label="slideTitle(item)"
      >
        <div class="flex shrink-0 items-center gap-2 px-4 pb-2 pt-3">
          <UIcon :name="item.icon" class="size-5 shrink-0 text-muted" aria-hidden="true" />
          <h2 :tabindex="compactMenu ? undefined : -1" :data-nav-heading="compactMenu ? undefined : ''" class="min-w-0 flex-1 truncate text-base font-semibold text-highlighted outline-none">
            {{ slideTitle(item) }}
          </h2>
          <NuxtLink
            v-if="!compactMenu"
            :to="item.to"
            class="inline-flex h-8 items-center gap-1 rounded-lg bg-elevated px-2.5 text-xs font-medium text-default hover:bg-accented"
            @click="emit('close')"
          >
            Open
            <UIcon name="i-ph-arrow-up-right" class="size-3.5 text-muted" aria-hidden="true" />
          </NuxtLink>
        </div>

        <div class="min-h-0 flex-1 overflow-y-auto overscroll-contain pb-4" @click.capture="onSlideClick">
          <nav v-if="sectionOf(item) === 'chat'" aria-label="Conversations" class="space-y-4">
            <LayoutChatNav :server-id="serverId" />
            <LayoutDirectMessages :server-id="serverId" kind="human" />
          </nav>
          <LayoutInboxNav v-else-if="sectionOf(item) === 'inbox'" :server-id="serverId" />
          <LayoutAgentsNav v-else-if="sectionOf(item) === 'agents'" :server-id="serverId" />
          <LayoutTasksNav v-else-if="sectionOf(item) === 'tasks' && showsTasks" :server-id="serverId" />
          <LayoutFactoryNav v-else-if="sectionOf(item) === 'factory' && showsFactory" :server-id="serverId" />
          <LayoutDatabasesNav v-else-if="sectionOf(item) === 'data' && can(Permission.readData)" :server-id="serverId" />
          <LayoutGadgetsNav v-else-if="sectionOf(item) === 'apps' && (can(Permission.useGadgets) || can(Permission.manageGadgets))" :server-id="serverId" />
          <LayoutCustomersNav v-else-if="sectionOf(item) === 'customers'" />
          <LayoutMediaNav v-else-if="sectionOf(item) === 'media'" />
          <LayoutSavedNav v-else-if="sectionOf(item) === 'saved'" />
          <LayoutSchedulesNav v-else-if="sectionOf(item) === 'schedules'" />
          <div v-else-if="sectionOf(item) === 'browser'" id="browser-section-nav" />
          <div v-else class="px-4 py-3">
            <NuxtLink
              :to="item.to"
              class="flex items-center gap-3 rounded-xl border border-default bg-muted/60 px-4 py-3.5 text-sm font-medium text-highlighted hover:bg-elevated"
              @click="emit('close')"
            >
              <UIcon :name="item.icon" class="size-5 shrink-0 text-primary" aria-hidden="true" />
              <span class="min-w-0 flex-1">Open {{ item.label }}</span>
              <UIcon name="i-ph-arrow-right" class="size-4 text-muted" aria-hidden="true" />
            </NuxtLink>
          </div>
        </div>
      </section>
    </div>

    <!-- Active Live call return banner if connected -->
    <div v-if="live.connection === 'connected' && live.currentChannelId" class="shrink-0 px-3 pb-2 pt-1.5">
      <UButton
        :icon="live.currentKind === 'call' ? 'i-ph-phone' : 'i-ph-waveform'"
        :label="live.currentTitle || 'Return to live'"
        color="success"
        variant="soft"
        block
        size="sm"
        @click="emit('close'); navigateTo(`/channels/${live.currentChannelId}`)"
      />
    </div>
  </div>
</template>
