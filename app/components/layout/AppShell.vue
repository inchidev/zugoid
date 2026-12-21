<script setup lang="ts">
import type { ServerSectionLink } from '~/composables/useServerSectionViews'
import { hasServerNavigationMenu, serverNavigationSection, type ServerNavigationSection } from '~~/shared/server-navigation'
import { useEventListener, useMounted } from '@vueuse/core'
import { serverConnectionKey } from '../../composables/useServerSocket'
import { useThreadNavigation } from '../../composables/useThreadNavigation'
import { desktopAgentDockKey } from '../../composables/useRightPanelContext'

const ui = useUiStore()
const props = defineProps<{
  embedded?: boolean
  serverId?: string
}>()
const { serverId: defaultServerId } = useServer()

const isMobile = useIsMobile()
const serverId = computed(() => props.serverId || defaultServerId.value || ui.last()?.serverId)
const navigation = useServerSectionViews(() => serverId.value || '')
const keyboardHeight = ref<number | null>(null)
const keyboardOpen = computed(() => keyboardHeight.value !== null)
let fullViewportHeight = 0
let viewportWidth = 0

function restorePageScroll() {
  if (!keyboardOpen.value || window.scrollY === 0 || (window.visualViewport?.scale ?? 1) !== 1) return
  // Safari can scroll the document to the input's old position after the shell
  // has fitted it above the keyboard. Only the panes inside the shell scroll.
  window.scrollTo({ top: 0, behavior: 'instant' })
}

// Browsers can shrink only the visual viewport, while the native WebView shrinks the layout.
function updateKeyboard() {
  const width = window.innerWidth
  if (width !== viewportWidth) {
    viewportWidth = width
    fullViewportHeight = 0
  }
  fullViewportHeight = Math.max(fullViewportHeight, window.innerHeight)
  const editing = document.activeElement?.matches(
    'textarea, input:not([type]), input:is([type=text], [type=search], [type=email], [type=password], [type=tel], [type=url], [type=number]), [contenteditable=true], [contenteditable=plaintext-only]',
  )
  const visibleHeight = window.visualViewport?.height ?? window.innerHeight
  keyboardHeight.value = isMobile.value && editing && fullViewportHeight - visibleHeight > 120
    ? Math.floor(visibleHeight)
    : null
  if (keyboardOpen.value && window.scrollY !== 0) void nextTick(restorePageScroll)
}

onMounted(updateKeyboard)
useEventListener('resize', updateKeyboard)
useEventListener('scroll', restorePageScroll, { passive: true })
useEventListener(() => import.meta.client ? window.visualViewport : null, 'resize', updateKeyboard)
useEventListener(['focusin', 'focusout'], () => requestAnimationFrame(updateKeyboard))

// Presence, unread dots, and incoming calls must keep working on every page, not
// only while a conversation is open, so the server connection lives here.
const session = useSessionStore()
const presence = usePresenceStore()
watch(() => session.user?.id, id => presence.setSelf(id ?? null), { immediate: true })
const { connection: serverConnection } = useServerSocket(() => serverId.value || '')
provide(serverConnectionKey, serverConnection)
const showSections = computed(() => isMobile.value && ui.mobilePane === 'sections')
const open = computed(() => isMobile.value && (ui.mobilePane === 'channels' || showSections.value))

// Follow the router's live route: page-level routes miss child-only changes,
// such as opening a thread of the current channel from the drawer.
const router = useRouter()
const liveRoute = router.currentRoute
const { closeThread } = useThreadNavigation()
const hasMenu = computed(() => hasServerNavigationMenu(liveRoute.value.path))
const agentDock = ref<HTMLElement | null>(null)
provide(desktopAgentDockKey, agentDock)
const section = computed(() => serverNavigationSection(liveRoute.value.path))
const hasOwnRightPanel = computed(() => {
  const path = liveRoute.value.path
  if (section.value === 'chat') return true
  if (section.value === 'agents' && path !== '/agents' && path !== '/agents/mine') return true
  return false
})
const showGlobalRightPanel = computed(() => (
  Boolean(serverId.value)
  && !hasOwnRightPanel.value
  && (isMobile.value ? ui.mobilePane === 'assistant' : Boolean(ui.globalRightPanelOpen))
))
const mobileRightPanelOpen = computed(() => (
  hasOwnRightPanel.value ? ui.mobilePane === 'members' : ui.mobilePane === 'assistant'
))
const mobileThreadOpen = computed(() => (
  isMobile.value && hasOwnRightPanel.value && ui.mobilePane === 'members'
  && ui.rightPanelTab === 'threads' && Boolean(ui.threadId)
  && ui.threadParentId === liveRoute.value.params.channel
))
const hubSection = ref<ServerNavigationSection | null>(null)
let paneBeforeMenu: 'chat' | 'members' | 'assistant' = 'chat'
watch(() => ui.mobilePane, (pane, previous) => {
  if ((pane === 'channels' || pane === 'sections') && previous !== 'channels' && previous !== 'sections') {
    paneBeforeMenu = previous
  }
}, { flush: 'sync' })

const canGoBack = computed(() => open.value || mobileRightPanelOpen.value || historyHas('back'))
const canGoForward = computed(() => !open.value && historyHas('forward'))

function historyHas(direction: 'back' | 'forward') {
  // Reading the current route makes the history capability update on navigation.
  if (!liveRoute.value.path) return false
  const target = router.options.history.state[direction]
  return typeof target === 'string' && target.startsWith('/') && !target.startsWith('//')
}

function dismissMobileOverlay() {
  if (open.value) closeNavigation()
  else if (mobileThreadOpen.value) void closeThread(true)
  else if (mobileRightPanelOpen.value) ui.mobilePane = 'chat'
}

function goBack() {
  if (open.value || mobileRightPanelOpen.value) dismissMobileOverlay()
  else if (historyHas('back')) router.back()
}

function goForward() {
  if (canGoForward.value) router.forward()
}

function openHub(targetSection?: ServerNavigationSection | null) {
  hubSection.value = targetSection ?? section.value
  ui.mobilePane = 'channels'
}
function toggleHub() {
  if (open.value) closeNavigation()
  else openHub(section.value)
}
function selectHubSection(targetSection: ServerNavigationSection) {
  hubSection.value = targetSection
}
function confirmHubSection(item: ServerSectionLink) {
  const targetSection = serverNavigationSection(item.path)
  closeNavigation()
  if (targetSection !== section.value) {
    void navigateTo(item.to)
  }
}
function selectSection(_path: string) {
  if (!isMobile.value) return
  hubSection.value = null
  ui.mobilePane = 'chat'
}
function selectResource(navigates: boolean) {
  hubSection.value = null
  // Selecting the already-open conversation does not change the URL.
  if (isMobile.value && navigates) ui.mobilePane = 'chat'
}
function toggleMobileRightPanel() {
  hubSection.value = null
  if (hasOwnRightPanel.value) {
    ui.mobilePane = ui.mobilePane === 'members' ? 'chat' : 'members'
  }
  else {
    ui.mobilePane = ui.mobilePane === 'assistant' ? 'chat' : 'assistant'
  }
}
watch(() => liveRoute.value.fullPath, () => {
  if (!isMobile.value) return
  hubSection.value = null
  ui.mobilePane = 'chat'
})

// The phone/desktop split lives in CSS (see .channel-drawer) so the first paint is
// right before hydration. Mobile navigation opens and closes via the persistent bottom bar.
const drawer = ref<HTMLElement | null>(null)
const mounted = useMounted()
const drawerStyle = computed(() => {
  // The saved width lives in localStorage, which the server cannot see; apply it
  // after mount so hydration matches and the CSS default covers the first paint.
  if (!mounted.value) return {}
  if (!isMobile.value) return { '--channel-pane-width': `${ui.channelPaneWidth}px` }
  return { transform: open.value ? 'translateX(0)' : 'translateX(-100%)' }
})

let navigationTrigger: HTMLElement | null = null
watch([open, showSections, section], async ([isOpen], [wasOpen]) => {
  if (isOpen && !wasOpen) {
    const active = document.activeElement
    navigationTrigger = active instanceof HTMLElement && active.closest('[aria-controls="channel-navigation"], [aria-label="Mobile navigation"]')
      ? active
      : null
  }
  await nextTick()
  if (open.value) {
    drawer.value?.querySelector<HTMLElement>('[data-nav-heading]')?.focus({ preventScroll: true })
  }
  else if (wasOpen) {
    navigationTrigger?.focus({ preventScroll: true })
    navigationTrigger = null
  }
})

watch(isMobile, (mobile) => {
  if (!mobile) {
    hubSection.value = null
    ui.mobilePane = 'chat'
  }
})

const backdropOpacity = computed(() => (open.value ? 1 : 0))

function onKeydown(event: KeyboardEvent) {
  if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key === '.') {
    event.preventDefault()
    if (hasOwnRightPanel.value) {
      if (isMobile.value) toggleMobileRightPanel()
      else ui.rightPanelOpen = !ui.rightPanelOpen
    }
    else if (isMobile.value) {
      toggleMobileRightPanel()
    }
    else {
      ui.toggleGlobalRightPanel?.()
    }
    return
  }
  if (event.key !== 'Escape' || event.defaultPrevented) return
  if (open.value) {
    closeNavigation()
  }
  else if (isMobile.value && ui.mobilePane === 'assistant') {
    ui.mobilePane = 'chat'
  }
}

function closeNavigation() {
  hubSection.value = null
  ui.mobilePane = paneBeforeMenu
}

onMounted(() => window.addEventListener('keydown', onKeydown))
onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown))
</script>

<template>
  <div
    class="flex h-full min-h-0 flex-col overflow-hidden bg-default dark:bg-black"
    :style="keyboardHeight ? { height: `${keyboardHeight}px` } : undefined"
  >
    <div class="relative flex min-h-0 flex-1 overflow-clip">
      <aside
        v-if="serverId && (!embedded || isMobile)"
        v-show="isMobile || liveRoute.path !== '/desktop' || ui.desktopRailOpen"
        id="channel-navigation"
        ref="drawer"
        class="channel-drawer flex min-h-0 shrink-0 bg-muted dark:bg-black md:border-e md:border-default"
        :class="{ 'rail-only': !hasMenu }"
        :style="drawerStyle"
        :aria-hidden="isMobile && !open ? 'true' : undefined"
        :inert="isMobile && !open"
      >
        <LayoutNavShell
          :server-id="serverId"
          :navigation="navigation"
          :show-sections="showSections"
          :mobile-hub-open="open"
          :mobile-hub-section="hubSection ?? section"
          @select-section="selectSection"
          @select-resource="selectResource"
          @close-mobile-hub="closeNavigation"
          @update-mobile-hub-section="hubSection = $event"
        />
        <LayoutResizeHandle
          v-if="!isMobile && hasMenu"
          v-model="ui.channelPaneWidth"
          :min="200"
          :max="360"
          side="end"
          label="Resize section menu"
        />
      </aside>
      <button
        v-if="serverId"
        type="button"
        class="channel-backdrop absolute inset-0 z-20 bg-black/60 md:hidden"
        :class="open ? '' : 'pointer-events-none'"
        :style="{ opacity: backdropOpacity }"
        tabindex="-1"
        aria-label="Close navigation"
        @click="closeNavigation"
      />
      <div
        :data-desktop-window="embedded || undefined"
        class="server-content flex min-h-0 min-w-0 flex-1 flex-col dark:bg-black"
        :class="serverId && !keyboardOpen && ui.mobileNavigationMode === 'bar' ? 'md:pb-[var(--df-safe-area-bottom)]' : 'pb-[var(--df-safe-area-bottom)]'"
        :inert="open || (isMobile && ui.mobilePane === 'assistant')"
      >
        <slot />
      </div>
      <Teleport v-if="serverId && (showGlobalRightPanel || agentDock)" :to="agentDock || 'body'" :disabled="showGlobalRightPanel">
        <LayoutGlobalRightPanel
          :server-id="serverId"
          :overlay="isMobile"
          :floating="!showGlobalRightPanel"
        />
      </Teleport>
      <LayoutFloatingNavigation
        v-if="!embedded && serverId && isMobile && ui.mobileNavigationMode === 'floating'"
        v-model:side="ui.floatingNavigationSide"
        v-model:height="ui.floatingNavigationHeight"
        :open="open"
        :above-composer="hasOwnRightPanel"
        :keyboard-height="keyboardHeight"
        :can-back="canGoBack"
        :can-forward="canGoForward"
        :can-dismiss="open || mobileRightPanelOpen"
        @toggle="toggleHub"
        @back="goBack"
        @forward="goForward"
        @dismiss="dismissMobileOverlay"
      />
    </div>
    <LayoutMobileNavigation
      v-if="!embedded && serverId && !keyboardOpen && !mobileThreadOpen && ui.mobileNavigationMode === 'bar'"
      :views="navigation.views.value"
      :section="section"
      :hub-open="open"
      :hub-section="hubSection ?? section"
      :right-panel-open="mobileRightPanelOpen"
      class="md:hidden"
      @select-section="selectSection"
      @toggle-hub="toggleHub"
      @open-hub="openHub"
      @select-hub-section="selectHubSection"
      @confirm-hub-section="confirmHubSection"
      @toggle-right-panel="toggleMobileRightPanel"
    />
  </div>
</template>

<style scoped>
:global(.dark) .server-content { --ui-bg: #000; }
.server-content[data-desktop-window] {
  --ui-border: color-mix(in oklab, var(--ui-text) 7%, transparent);
}
/* Phones: an off-canvas drawer over the page. */
.channel-drawer {
  position: absolute;
  inset-block: 0;
  inset-inline-start: 0;
  z-index: 30;
  width: 100%;
  transform: translateX(-100%);
  transition: transform 260ms cubic-bezier(0.32, 0.72, 0, 1);
  will-change: transform;
}

/* Wider screens: a section rail plus the selected section's resizable menu. */
@media (min-width: 768px) {
  .channel-drawer {
    position: relative;
    z-index: auto;
    width: calc(var(--df-section-rail-width) + var(--channel-pane-width, 240px));
    transform: none;
    transition: none;
  }

  .channel-drawer.rail-only {
    width: var(--df-section-rail-width);
  }
}

.channel-backdrop {
  opacity: 0;
  transition: opacity 220ms ease;
}

@media (prefers-reduced-motion: reduce) {
  .channel-drawer,
  .channel-backdrop {
    transition-duration: 1ms;
  }
}
</style>
