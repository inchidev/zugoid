<script setup lang="ts">
import ServerAvatar from '../../../packages/client-ui/ServerAvatar.vue'
import type { DropdownMenuItem } from '@nuxt/ui'
import { Permission } from '~~/shared/permissions'
import { serverNavigationSection, type ServerNavigationSection } from '~~/shared/server-navigation'
import { sectionLinkLabel, type ServerSectionLink, type useServerSectionViews } from '~/composables/useServerSectionViews'

const props = defineProps<{
  serverId: string
  navigation: ReturnType<typeof useServerSectionViews>
  serverName: string
  serverIconUrl?: string
  serverItems: DropdownMenuItem[][]
  canOpenServerSettings: boolean
  open: boolean
  initialSection: ServerNavigationSection | null
}>()

const emit = defineEmits<{
  close: []
  selectResource: [navigates: boolean]
}>()

const session = useSessionStore()
const live = useLiveStore()
const nav = useNavActions()
const commands = useCommandPalette()
const showZugoid = useShowZugoid()
const hasNativeSwitcher = import.meta.client ? Boolean(window.__ZUGOID_NATIVE_SHOW_SERVERS__) : false

const { views, can, showsTasks, showsFactory } = props.navigation
const deckEl = ref<HTMLElement | null>(null)
const tocEl = ref<HTMLElement | null>(null)
const activeIndex = ref(0)
let scrollFrame = 0
let programmaticTarget: number | null = null
let programmaticTimer: ReturnType<typeof setTimeout> | null = null

// Swipe down on the header or bottom TOC bar to dismiss the Hub smoothly.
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
  if (shouldClose) emit('close')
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

function centerTocItem(index: number, behavior: ScrollBehavior = 'smooth') {
  const button = tocEl.value?.querySelector<HTMLElement>(`[data-toc-index="${index}"]`)
  button?.scrollIntoView({ behavior, inline: 'center', block: 'nearest' })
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
  centerTocItem(clamped, behavior)
}

function onDeckScroll() {
  if (scrollFrame) return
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
      centerTocItem(clamped, 'smooth')
    }
  })
}

function onTocClick(index: number, item: ServerSectionLink) {
  if (index === activeIndex.value) {
    emit('close')
    // Stay on the exact open channel/thread/task if already inside this section.
    if (sectionOf(item) !== props.initialSection) {
      void navigateTo(item.to)
    }
    return
  }
  scrollToSlide(index, 'smooth')
}

function onSlideClick(event: MouseEvent) {
  emit('selectResource', event.target instanceof Element && Boolean(event.target.closest('a[href]')))
}

function openSearch() {
  emit('close')
  void nextTick(() => commands.show())
}

function openAccountSettings() {
  emit('close')
  void nextTick(() => nav.openUserSettings())
}

function openServerSettings() {
  emit('close')
  void nextTick(() => nav.openServerSettings())
}

watch(() => props.open, async (isOpen) => {
  if (!isOpen) {
    clearProgrammaticTarget()
    dismissTouch = null
    dismissOffsetY.value = 0
    return
  }
  const targetIndex = indexForSection(props.initialSection)
  activeIndex.value = targetIndex
  await nextTick()
  scrollToSlide(targetIndex, 'instant')
}, { immediate: true })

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
          icon="i-ph-x"
          color="neutral"
          variant="ghost"
          class="size-10 justify-center"
          aria-label="Close navigation"
          @click="emit('close')"
        />
      </div>
    </header>

    <LayoutSpaceSwitcher :server-id="serverId" />

    <!-- Arc-style horizontal swipeable section menus -->
    <div
      ref="deckEl"
      class="flex min-h-0 flex-1 snap-x snap-mandatory overflow-x-auto overflow-y-hidden [scrollbar-width:none]"
      aria-label="Section menus"
      @scroll.passive="onDeckScroll"
      @scrollend="clearProgrammaticTarget"
    >
      <section
        v-for="item in views"
        :key="item.path"
        class="flex h-full w-full shrink-0 snap-start flex-col overflow-hidden"
        :aria-label="slideTitle(item)"
      >
        <div class="flex shrink-0 items-center gap-2 px-4 pb-2 pt-3">
          <UIcon :name="item.icon" class="size-5 shrink-0 text-muted" aria-hidden="true" />
          <h2 tabindex="-1" data-nav-heading class="min-w-0 flex-1 truncate text-base font-semibold text-highlighted outline-none">
            {{ slideTitle(item) }}
          </h2>
          <NuxtLink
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
    <div v-if="live.connection === 'connected' && live.currentChannelId" class="shrink-0 px-3 pt-1.5">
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

    <!-- Bottom Arc-style icon TOC: fixed-width slots prevent layout shift while swiping; swipe down to close -->
    <nav
      aria-label="Section switcher"
      class="shrink-0 border-t border-default/70 bg-default/95 px-3 pb-[max(0.5rem,var(--df-safe-area-bottom))] pt-2 backdrop-blur-md dark:bg-black/95"
      @touchstart.passive="onDismissTouchStart"
      @touchmove.passive="onDismissTouchMove"
      @touchend.passive="onDismissTouchEnd"
      @touchcancel.passive="onDismissTouchEnd"
    >
      <div
        ref="tocEl"
        class="mx-auto flex max-w-[30rem] items-center gap-1 overflow-x-auto rounded-[1.5rem] border border-default bg-elevated/80 p-1 [scrollbar-width:none]"
      >
        <button
          v-for="(item, index) in views"
          :key="item.path"
          type="button"
          :data-toc-index="index"
          :aria-current="index === activeIndex ? 'true' : undefined"
          :aria-label="sectionLinkLabel(item)"
          :title="item.label"
          class="relative flex size-10 shrink-0 items-center justify-center rounded-[1.125rem] transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary"
          :class="index === activeIndex
            ? 'bg-inverted text-inverted shadow-xs'
            : 'text-muted hover:text-default'"
          @click="onTocClick(index, item)"
        >
          <UIcon :name="item.icon" class="size-[20px] shrink-0" aria-hidden="true" />
          <span
            v-if="item.count"
            class="absolute -top-0.5 end-0.5 min-w-3.5 rounded-full bg-primary px-1 text-center text-[9px] leading-3.5 text-inverted"
            aria-hidden="true"
          >{{ item.count > 99 ? '99+' : item.count }}</span>
          <span
            v-else-if="item.dot"
            class="absolute end-1.5 top-1.5 size-1.5 rounded-full bg-primary"
            aria-hidden="true"
          />
        </button>
      </div>
    </nav>
  </div>
</template>
