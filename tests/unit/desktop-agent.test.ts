// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { computed, ref, watch } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query'
import Panel from '../../app/components/layout/GlobalRightPanel.vue'

const client = new QueryClient()
let panel: ReturnType<typeof mount> | undefined
afterEach(() => {
  panel?.unmount()
  client.clear()
  vi.unstubAllGlobals()
})

it('keeps one Desktop composer and opens its conversation only on a message', async () => {
  const openGlobalRightPanel = vi.fn()
  const send = vi.fn()
  const api = async (path: string) => path === '/api/personal-agent'
    ? { personal: { agentId: 'agent', channelId: 'personal' } } : { members: [] }
  const globals = {
    ref, computed, watch,
    useUiStore: () => ({ globalRightPanelTab: 'agent', openGlobalRightPanel }),
    useSessionStore: () => ({ user: { id: 'owner' } }),
    useApi: () => ({ api }),
    useToast: () => ({}),
    useRouter: () => ({ currentRoute: ref({ path: '/desktop' }) }),
    useIsMobile: () => ref(false),
    useHiddenSections: () => ref(new Set()),
    useSpaces: () => ({}),
    useRightPanelContext: () => ({ currentContext: ref({ title: 'Desktop' }), pendingPrompt: ref('') }),
    useChannelSocket: () => ({ send }),
    usePermissions: () => ({ can: () => false }),
  }
  for (const [key, value] of Object.entries(globals)) vi.stubGlobal(key, value)
  const Composer = { props: ['send', 'channelId'], template: '<textarea />' }
  panel = mount(Panel, {
    props: { serverId: 'server', floating: true },
    global: {
      plugins: [[VueQueryPlugin, { queryClient: client }]],
      stubs: {
        ChatComposer: Composer, ChatMessageList: true, ChatAgentActivity: true, ChatBrowserPanel: true,
        LayoutEdgeTabs: true, LayoutResizeHandle: true, LayoutSkeleton: true, UButton: true, UIcon: true, UTooltip: true,
      },
    },
  })
  await flushPromises()
  const input = panel.getComponent(Composer)
  expect(input.props('channelId')).toBe('personal')
  expect(panel.find('chat-message-list-stub').exists()).toBe(false)
  await input.get('textarea').setValue('Draft')
  const submit = input.props('send')
  submit({ t: 'typing', active: true })
  expect(openGlobalRightPanel).not.toHaveBeenCalled()
  const message = { t: 'message.create', content: 'Hello', clientId: 'one' }
  submit(message)
  expect(openGlobalRightPanel).toHaveBeenCalledExactlyOnceWith('agent')
  expect(send.mock.calls).toEqual([[{ t: 'typing', active: true }], [message]])
  await panel.setProps({ floating: false })
  expect(panel.find('chat-message-list-stub').exists()).toBe(true)
  expect(panel.get('textarea').element.value).toBe('Draft')
  await panel.setProps({ floating: true })
  expect(panel.get('textarea').element).toBe(input.element)
})
