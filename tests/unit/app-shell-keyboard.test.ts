// @vitest-environment happy-dom
import { mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { computed, nextTick, onBeforeUnmount, onMounted, provide, reactive, ref, watch } from 'vue'
import AppShell from '../../app/components/layout/AppShell.vue'

const viewport = Object.assign(new EventTarget(), { height: 714, scale: 1 })
const scrollTo = vi.fn(() => vi.stubGlobal('scrollY', 0))
const FloatingNavigationStub = { props: { keyboardHeight: Number }, template: '<div />' }
let shell: VueWrapper | undefined
const ui = reactive({
  mobilePane: 'chat',
  mobileNavigationMode: 'bar',
  floatingNavigationSide: 'right',
  floatingNavigationHeight: -1,
  last: () => undefined,
})

beforeEach(() => {
  viewport.height = 714
  viewport.scale = 1
  scrollTo.mockClear()
  ui.mobilePane = 'chat'
  ui.mobileNavigationMode = 'bar'
  const autoImports = {
    computed, nextTick, onBeforeUnmount, onMounted, provide, ref, watch,
    useUiStore: () => ui,
    useServer: () => ({ serverId: ref('server') }),
    useIsMobile: () => ref(true),
    useServerSectionViews: () => ({ views: ref([]) }),
    useSessionStore: () => ({ user: null }),
    usePresenceStore: () => ({ setSelf: vi.fn() }),
    useServerSocket: () => ({ connection: ref('connected') }),
    useRouter: () => ({
      currentRoute: ref({ path: '/channels', fullPath: '/channels', params: {} }),
      options: { history: { state: {} } },
    }),
  }
  for (const [key, value] of Object.entries(autoImports)) vi.stubGlobal(key, value)
  vi.stubGlobal('innerWidth', 402)
  vi.stubGlobal('innerHeight', 714)
  vi.stubGlobal('visualViewport', viewport)
  vi.stubGlobal('scrollY', 0)
  vi.stubGlobal('scrollTo', scrollTo)
})

afterEach(() => {
  shell?.unmount()
  vi.unstubAllGlobals()
})

function mountShell() {
  shell = mount(AppShell, {
    attachTo: document.body,
    slots: { default: '<textarea aria-label="Message" />' },
    global: { stubs: { LayoutNavShell: true, LayoutMobileNavigation: true, LayoutFloatingNavigation: FloatingNavigationStub, LayoutResizeHandle: true, LayoutGlobalRightPanel: true } },
  })
  return shell
}

async function openKeyboard() {
  const app = mountShell()
  await nextTick()
  app.get('textarea').element.focus()
  expect(document.activeElement).toBe(app.get('textarea').element)
  viewport.height = 377
  vi.stubGlobal('innerHeight', 377)
  expect(window.visualViewport).toBe(viewport)
  expect(window.innerHeight).toBe(377)
  viewport.dispatchEvent(new Event('resize'))
  window.dispatchEvent(new Event('resize'))
  await nextTick()
  return app
}

it('restores the page when Safari scrolls to the old input position after the shell shrinks', async () => {
  const app = await openKeyboard()
  expect(app.attributes('style')).toContain('height: 377px')
  expect(app.find('layout-mobile-navigation-stub').exists()).toBe(false)

  vi.stubGlobal('scrollY', 337)
  window.dispatchEvent(new Event('scroll'))

  expect(window.scrollY).toBe(0)
  expect(app.get('textarea').element).toBe(document.activeElement)
})

it('leaves a zoomed viewport alone and brings back navigation when the keyboard closes', async () => {
  const app = await openKeyboard()
  viewport.scale = 1.2
  vi.stubGlobal('scrollY', 40)
  window.dispatchEvent(new Event('scroll'))
  expect(scrollTo).not.toHaveBeenCalled()

  app.get('textarea').element.blur()
  viewport.scale = 1
  viewport.height = 714
  vi.stubGlobal('innerHeight', 714)
  window.dispatchEvent(new Event('resize'))
  await nextTick()
  expect(app.find('layout-mobile-navigation-stub').exists()).toBe(true)
})

it('switches navigation modes and keeps the floating button above the keyboard', async () => {
  ui.mobileNavigationMode = 'floating'
  const app = await openKeyboard()
  expect(app.getComponent(FloatingNavigationStub).props('keyboardHeight')).toBe(377)
  app.get('textarea').element.blur()
  viewport.height = 714
  vi.stubGlobal('innerHeight', 714)
  viewport.dispatchEvent(new Event('resize'))
  window.dispatchEvent(new Event('resize'))
  await nextTick()
  expect(app.getComponent(FloatingNavigationStub).props('keyboardHeight')).toBeNull()
  expect(app.find('layout-mobile-navigation-stub').exists()).toBe(false)
  ui.mobileNavigationMode = 'header'
  await nextTick()
  expect(app.findComponent(FloatingNavigationStub).exists()).toBe(false)
  expect(app.find('layout-mobile-navigation-stub').exists()).toBe(false)
  ui.mobileNavigationMode = 'bar'
  await nextTick()
  expect(app.find('layout-mobile-navigation-stub').exists()).toBe(true)
})
