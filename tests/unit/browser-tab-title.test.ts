// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { defineComponent, h, nextTick, reactive, ref } from 'vue'
import { createMemoryHistory, createRouter, RouterView } from 'vue-router'
import { mount } from '@vue/test-utils'
import { useAttention } from '../../app/composables/useAttention.client'
import { useBrowserPageTitle, useBrowserTabTitle } from '../../app/composables/useBrowserTabTitle'

let view: ReturnType<typeof mount> | undefined
afterEach(() => {
  view?.unmount()
  vi.unstubAllGlobals()
})

it('updates the current label and Server name independently of unread changes', async () => {
  const session = reactive({ health: { appName: 'Studio' }, user: { id: 'member' } })
  const unread = ref(0)
  const unreadChannel = { id: 'design', unread: false }
  const taskTitle = ref('')
  const announce = vi.fn()
  const Empty = defineComponent(() => () => null)
  const Chat = defineComponent(() => {
    useBrowserPageTitle(route => route.params.channel === 'design' ? 'Design' : undefined)
    return () => null
  })
  const Board = defineComponent(() => {
    useBrowserPageTitle(route => route.query.task === 'draft' ? taskTitle.value : undefined)
    return () => null
  })
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/inbox', component: Empty },
      { path: '/channels/:channel', component: Chat },
      { path: '/projects/board', component: Board },
      { path: '/login', component: Empty, meta: { layout: 'auth' } },
      { path: '/mcp/authorize', component: Empty, meta: { layout: 'auth', browserTitle: 'Connect an MCP client' } },
    ],
  })
  vi.stubGlobal('useRouter', () => router)
  vi.stubGlobal('useAnnouncer', () => ({ polite: announce }))
  vi.stubGlobal('useSessionStore', () => session)
  vi.stubGlobal('useState', () => unread)
  vi.stubGlobal('usePrefsStore', () => ({}))
  vi.stubGlobal('useNuxtApp', () => ({
    $queryClient: { getQueriesData: ({ queryKey }: { queryKey: string[] }) => queryKey[0] === 'channels'
      ? [[['channels', 'server'], { channels: [unreadChannel] }]]
      : [] },
  }))
  const attention = useAttention()
  async function go(path: string) {
    await router.push(path)
    await nextTick()
  }

  await go('/inbox')
  view = mount(defineComponent(() => {
    useBrowserTabTitle()
    return () => h(RouterView)
  }), { global: { plugins: [router] } })
  expect(document.title).toBe('Inbox · Studio')
  expect(announce).toHaveBeenLastCalledWith('Inbox · Studio')

  unreadChannel.unread = true
  attention.sync()
  await nextTick()
  expect(document.title).toBe('(1) Inbox · Studio')
  expect(announce).toHaveBeenCalledTimes(1)
  await go('/channels/design')
  expect(document.title).toBe('(1) Design · Studio')
  expect(announce).toHaveBeenLastCalledWith('Design · Studio')
  await go('/channels/unknown')
  expect(document.title).toBe('(1) Chat · Studio')

  await go('/projects/board?task=draft')
  expect(document.title).toBe('(1) Tasks · Studio')
  taskTitle.value = '#17 Draft the outline'
  await nextTick()
  expect(document.title).toBe('(1) #17 Draft the outline · Studio')

  session.health.appName = 'Design Studio'
  unreadChannel.unread = false
  attention.sync()
  await nextTick()
  expect(document.title).toBe('#17 Draft the outline · Design Studio')
  await go('/projects/board')
  expect(document.title).toBe('Tasks · Design Studio')

  await go('/login')
  expect(document.title).toBe('Design Studio')
  await go('/mcp/authorize')
  expect(document.title).toBe('Connect an MCP client')
})
