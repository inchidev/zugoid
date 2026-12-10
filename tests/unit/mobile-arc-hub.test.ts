// @vitest-environment happy-dom
import { mount } from '@vue/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import MobileArcHub from '../../app/components/layout/MobileArcHub.vue'
import MobileNavigation from '../../app/components/layout/MobileNavigation.vue'
import type { ServerSectionLink } from '../../app/composables/useServerSectionViews'

const openServerSettings = vi.fn()
const openUserSettings = vi.fn()
const showCommands = vi.fn()
const navigateTo = vi.fn()

const views: ServerSectionLink[] = [
  { label: 'Inbox', icon: 'i-ph-tray', to: '/inbox', path: '/inbox', count: 2, dot: false },
  { label: 'Chat', icon: 'i-ph-chat-circle', to: '/channels', path: '/channels', count: 0, dot: true },
  { label: 'Tasks', icon: 'i-ph-kanban', to: '/projects/board', path: '/projects/board', count: 0, dot: false },
  { label: 'Customers', icon: 'i-ph-address-book', to: '/mail/mb/inbox', path: '/customers', count: 0, dot: true },
  { label: 'Browser', icon: 'i-ph-globe', to: '/browser', path: '/browser', count: 0, dot: false },
]

beforeEach(() => {
  openServerSettings.mockClear()
  openUserSettings.mockClear()
  showCommands.mockClear()
  navigateTo.mockClear()
  const autoImports = {
    computed, nextTick, onBeforeUnmount, ref, watch, navigateTo,
    useSessionStore: () => ({ user: { id: 'u1', displayName: 'Alex' } }),
    useLiveStore: () => ({ connection: 'disconnected', currentChannelId: null }),
    useNavActions: () => ({ openServerSettings, openUserSettings }),
    useCommandPalette: () => ({ show: showCommands }),
    useShowZugoid: () => ref(true),
  }
  for (const [key, value] of Object.entries(autoImports)) vi.stubGlobal(key, value)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

it('renders swipeable section slides without a duplicate bottom bar and exposes Server/Account settings', async () => {
  const wrapper = mount(MobileArcHub, {
    props: {
      serverId: 'srv-1',
      navigation: {
        views: ref(views),
        can: () => true,
        showsTasks: ref(true),
        showsFactory: ref(true),
      } as never,
      serverName: 'inchi',
      serverItems: [[{ label: 'Server settings' }]],
      canOpenServerSettings: true,
      open: true,
      activeSection: 'chat',
    },
    global: {
      stubs: {
        UDropdownMenu: { template: '<div><slot /></div>' },
        UAvatar: true,
        UButton: { props: ['ariaLabel'], template: '<button :aria-label="ariaLabel"><slot /></button>' },
        UIcon: true,
        NuxtLink: { props: ['to'], template: '<a :href="to"><slot /></a>' },
        ServerAvatar: true,
        BrandLogo: true,
        UserAvatar: true,
        LayoutSpaceSwitcher: true,
        LayoutChatNav: true,
        LayoutDirectMessages: true,
        LayoutInboxNav: true,
        LayoutTasksNav: true,
        LayoutCustomersNav: true,
        LayoutAgentsNav: true,
        LayoutFactoryNav: true,
        LayoutDatabasesNav: true,
        LayoutGadgetsNav: true,
        LayoutMediaNav: true,
      },
    },
  })
  await nextTick()

  expect(wrapper.text()).toContain('inchi')
  expect(wrapper.text()).toContain('Mail & Customers')
  // No second bottom bar inside the Hub; the single MobileNavigation bar controls it.
  expect(wrapper.find('nav[aria-label="Section switcher"]').exists()).toBe(false)
  expect(wrapper.findAll('section')).toHaveLength(5)
  // Browser page teleports its bookmarks and profiles nav into #browser-section-nav.
  expect(wrapper.find('#browser-section-nav').exists()).toBe(true)

  // Swiping down on the Hub header closes the Hub cleanly.
  const header = wrapper.get('header')
  await header.trigger('touchstart', { touches: [{ clientX: 160, clientY: 60 }] })
  await header.trigger('touchmove', { touches: [{ clientX: 162, clientY: 130 }] })
  await header.trigger('touchend')
  expect(wrapper.emitted('close')).toBeTruthy()

  // Server settings and Account settings are one tap away in the Hub header.
  await wrapper.get('button[aria-label="Server settings"]').trigger('click')
  await nextTick()
  expect(openServerSettings).toHaveBeenCalledOnce()

  await wrapper.get('button[aria-label="Account settings"]').trigger('click')
  await nextTick()
  expect(openUserSettings).toHaveBeenCalledOnce()

  wrapper.unmount()
})

it('keeps one persistent bottom bar that toggles the menu, switches slides, triggers haptics, and toggles the right panel', async () => {
  const haptic = vi.fn()
  window.__ZUGOID_NATIVE_HAPTIC__ = haptic
  const wrapper = mount(MobileNavigation, {
    props: {
      views,
      section: 'chat',
      hubOpen: true,
      hubSection: 'chat',
      rightPanelOpen: false,
    },
    global: {
      stubs: {
        UIcon: true,
        NuxtLink: { props: ['to'], template: '<a :href="to"><slot /></a>' },
      },
    },
  })
  await nextTick()

  // Left button toggles the menu; highlighted when open.
  const menuButton = wrapper.get('button[aria-controls="channel-navigation"]')
  expect(menuButton.attributes('data-current')).toBe('true')
  await menuButton.trigger('click')
  expect(wrapper.emitted('toggleHub')).toHaveLength(1)
  expect(haptic).toHaveBeenLastCalledWith('light')

  // While open, tapping an inactive section switches the Hub slide instead of closing.
  const links = wrapper.findAll('a')
  expect(links[1]!.attributes('aria-current')).toBe('page')
  await links[3]!.trigger('click')
  expect(wrapper.emitted('selectHubSection')?.[0]).toEqual(['customers'])
  expect(haptic).toHaveBeenLastCalledWith('selection')

  // Tapping the active section confirms/closes the Hub.
  await links[1]!.trigger('click')
  expect(wrapper.emitted('confirmHubSection')?.[0]?.[0]).toMatchObject({ path: '/channels' })
  expect(haptic).toHaveBeenLastCalledWith('selection')

  // Right button toggles the right panel.
  await wrapper.get('button[aria-label="Open right panel"]').trigger('click')
  expect(wrapper.emitted('toggleRightPanel')).toHaveLength(1)
  expect(haptic).toHaveBeenLastCalledWith('light')

  delete window.__ZUGOID_NATIVE_HAPTIC__
  wrapper.unmount()
})
