// @vitest-environment happy-dom
import { mount } from '@vue/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import MobileArcHub from '../../app/components/layout/MobileArcHub.vue'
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

it('renders Arc swipeable section slides, Mail & Customers heading, and direct Server/Account settings buttons', async () => {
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
      initialSection: 'chat',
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
  const tocButtons = wrapper.findAll('[data-toc-index]')
  expect(tocButtons).toHaveLength(4)
  expect(tocButtons[1]!.attributes('aria-current')).toBe('true')

  // Tapping an inactive section in the bottom TOC jumps the deck to that slide.
  await tocButtons[3]!.trigger('click')
  expect(tocButtons[3]!.attributes('aria-current')).toBe('true')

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
