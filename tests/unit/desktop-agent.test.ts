// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { computed, effectScope, ref, watch, type Ref } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query'
import Panel from '../../app/components/layout/GlobalRightPanel.vue'
import { useDesktopAgent } from '../../app/composables/useDesktopAgent'
import type { ServerMsg } from '../../shared/types'

const client = new QueryClient()
let panel: ReturnType<typeof mount> | undefined
afterEach(() => {
  panel?.unmount()
  client.clear()
  vi.unstubAllGlobals()
})

it('previews the selected model and waits for the thread socket before sending a follow-up', async () => {
  const enabled = ref(false)
  const api = vi.fn(async (path: string) => {
    if (path === '/api/personal-agent') return { personal: { agentId: 'agent', channelId: 'dm', spaceId: 'space' } }
    if (path.endsWith('/agent-model')) {
      const selected = path.includes('/thread/') ? 'second' : 'first'
      return { selected, models: [{ value: selected, label: selected, provider: 'Test' }] }
    }
    return { run: { agentId: 'agent', channelId: 'thread', status: 'completed', resultText: 'Done' } }
  })
  vi.stubGlobal('useApi', () => ({ api }))
  const sent: string[] = []
  vi.stubGlobal('useChannelSocket', (channel: Ref<string>, receive: (event: ServerMsg) => void) => {
    const connection = ref('connecting')
    watch(channel, () => {
      connection.value = 'connecting'
      setTimeout(() => { connection.value = 'connected' }, 5)
    })
    return { connection, send: ({ clientId }: { clientId: string }) => {
      expect(connection.value).toBe('connected')
      sent.push(channel.value)
      receive({ t: 'desktop.started', clientId, runId: 'run' })
    } }
  })
  const scope = effectScope()
  try {
    const agent = scope.run(() => useDesktopAgent(enabled, vi.fn(), () => 'space'))!
    enabled.value = true
    await flushPromises()
    expect(agent.modelLabel.value).toBe('Test / first')
    expect(sent).toEqual([])
    const say = () => agent.talk('Hello', 'en', new AbortController().signal, () => 'Fallback')
    await expect(say()).resolves.toBe('Done')
    await expect(say()).resolves.toBe('Done')
    expect(sent).toEqual(['dm', 'thread'])
    expect(agent.modelLabel.value).toBe('Test / second')
    enabled.value = false
    expect(agent.modelLabel.value).toBe('')
  } finally {
    scope.stop()
  }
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

it('cancels just the declined turn, ignores retries and leaves Voice enabled', async () => {
  const enabled = ref(false)
  const api = vi.fn(async (path: string) => {
    if (path === '/api/personal-agent') return { personal: { agentId: 'agent', channelId: 'dm', spaceId: 'space' } }
    if (path.endsWith('/agent-model')) return { selected: 'model', models: [] }
    return {}
  })
  vi.stubGlobal('useApi', () => ({ api }))
  const operate = vi.fn()
  vi.stubGlobal('useChannelSocket', (_channel: Ref<string>, receive: (event: ServerMsg) => void) => ({
    connection: ref('connected'),
    send: ({ clientId }: { clientId: string }) => {
      receive({ t: 'desktop.started', clientId, runId: 'run' })
      for (const callId of ['first', 'retry']) receive({
        t: 'desktop.request', clientId, runId: 'run', callId, operation: { tool: 'observe_window', window: 'Inbox' },
      })
    },
  }))
  const scope = effectScope()
  try {
    const agent = scope.run(() => useDesktopAgent(enabled, operate, () => 'space'))!
    enabled.value = true
    operate.mockImplementation((_operation, signal) => agent.decline(signal))
    await expect(agent.talk('Look', 'en', new AbortController().signal, () => '')).resolves.toBe('Request stopped.')
    expect(operate).toHaveBeenCalledOnce()
    expect(api).toHaveBeenCalledWith('/api/agent-runs/run/cancel', { method: 'POST' })
    expect(enabled.value).toBe(true)
  } finally {
    scope.stop()
  }
})

it('resumes a previous personal thread only on demand and cancels late Run acknowledgements', async () => {
  const enabled = ref(false)
  const api = vi.fn(async (path: string) => path === '/api/personal-agent'
    ? { personal: { agentId: 'agent', channelId: 'dm', spaceId: 'space' }, lastVoice: 'old-thread' }
    : { selected: 'model', models: [] })
  vi.stubGlobal('useApi', () => ({ api }))
  const controller = new AbortController()
  const scope = effectScope()
  let sent = ''
  vi.stubGlobal('useChannelSocket', (channel: Ref<string>, receive: (event: ServerMsg) => void) => ({
    connection: ref('connected'),
    send: ({ clientId }: { clientId: string }) => {
      sent = channel.value
      controller.abort()
      receive({ t: 'desktop.started', clientId, runId: 'late' })
    },
  }))
  try {
    const agent = scope.run(() => useDesktopAgent(enabled, vi.fn(), () => 'space'))!
    enabled.value = true
    await flushPromises()
    expect(agent.previous.value?.thread).toBe('old-thread')
    expect(agent.thread.value).toBe('')
    agent.resume()
    await expect(agent.talk('Look', 'en', controller.signal, () => '')).rejects.toThrow()
    expect(sent).toBe('old-thread')
    expect(api).toHaveBeenCalledWith('/api/agent-runs/late/cancel', { method: 'POST' })
    enabled.value = false
    expect(agent.thread.value).toBe('')
  } finally {
    scope.stop()
  }
})
