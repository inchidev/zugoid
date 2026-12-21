import { nextTick, ref, watch } from 'vue'
import { until } from '@vueuse/core'
import { agentModelLabel, type AgentModelOption } from '~~/shared/agent-providers'
import type { DesktopLanguage, DesktopOperation } from '~~/shared/desktop-agent'
import type { ServerMsg } from '~~/shared/types'

type Personal = { agentId: string; channelId: string | null; spaceId: string | null }
type Run = { channelId: string; agentId: string; status: string; lastError: string | null; resultText: string | null }
type Turn = {
  clientId: string
  runId?: string
  signal: AbortSignal
  start: (id: string) => void
  fail: (err: Error) => void
}

export function useDesktopAgent(
  enabled: Ref<boolean>,
  operate: (operation: DesktopOperation, signal: AbortSignal) => Promise<unknown>,
  spaceId: () => string | undefined,
) {
  const { api } = useApi()
  const channel = ref('')
  const parent = ref('')
  const thread = ref('')
  const status = ref('')
  const modelLabel = ref('')
  const actions = ref<string[]>([])
  const previous = ref<{ parent: string; thread: string }>()
  function resume() {
    if (!enabled.value || !previous.value || active || thread.value) return
    parent.value = previous.value.parent
    thread.value = previous.value.thread
    previous.value = undefined
    previewModel()
  }
  function previewModel() {
    preview?.abort()
    const controller = new AbortController()
    preview = controller
    void resolveAgent(controller.signal, true).catch(() => {
      if (!controller.signal.aborted) modelLabel.value = 'Model unavailable'
    })
  }
  let preview: AbortController | undefined
  let current: Turn | undefined
  let active: AbortController | undefined
  const cancelled = new Set<string>()
  function cancelRun(id: string) {
    void api('/api/agent-runs/' + id + '/cancel', { method: 'POST' }).catch(() => {})
  }
  const declined = new Error('Desktop permission declined')
  // End the turn so a model retry cannot repeatedly ask for the same permission.
  function decline(signal: AbortSignal) {
    if (current?.signal === signal) current.fail(declined)
  }
  const socket = useChannelSocket(channel, receive)

  watch(enabled, (open, _, onCleanup) => {
    active?.abort()
    parent.value = thread.value = channel.value = status.value = modelLabel.value = ''
    previous.value = undefined
    actions.value = []
    if (!open) return
    previewModel()
    onCleanup(() => preview?.abort())
  }, { flush: 'sync' })
  watch(socket.connection, state => {
    if (current && state !== 'connected') current.fail(new Error('Desktop disconnected. Please try again.'))
  })

  function receive(event: ServerMsg) {
    // The person may interrupt before the Server has acknowledged the Run.
    if (event.t === 'desktop.started' && cancelled.delete(event.clientId)) {
      if (event.runId) cancelRun(event.runId)
      return
    }
    const turn = current
    if (!turn || !enabled.value || turn.signal.aborted || !('clientId' in event) || event.clientId !== turn.clientId) return
    if (event.t === 'error') turn.fail(new Error(event.message))
    if (event.t === 'desktop.started') {
      if (!event.runId) return turn.fail(new Error('My agent could not start. Check access and model settings.'))
      turn.runId = event.runId
      turn.start(event.runId)
    }
    if (event.t === 'desktop.request') {
      if (turn.runId && event.runId !== turn.runId) return
      turn.runId = event.runId
      void handle(turn, event)
    }
  }

  async function handle(turn: Turn, event: Extract<ServerMsg, { t: 'desktop.request' }>) {
    const { operation, callId } = event
    status.value = { observe_desktop: 'Looking at Desktop', arrange_desktop: 'Arranging windows',
      observe_window: 'Reading a window', control_window: 'Using a window' }[operation.tool]
    let result: string
    try {
      const output = await operate(operation, turn.signal)
      result = typeof output === 'string' ? output : JSON.stringify(output)
    }
    catch (err) { result = err instanceof Error ? err.message : 'Window unavailable' }
    if (turn !== current || turn.signal.aborted || !enabled.value) return
    socket.send({ t: 'desktop.result', callId, result: result.slice(0, 16000) })
    status.value = 'Thinking'
  }

  async function resolveAgent(signal: AbortSignal, previewOnly = false) {
    const { personal, lastVoice } = await api<{ personal: Personal | null; lastVoice?: string }>('/api/personal-agent', {
      signal, query: previewOnly && !thread.value ? { desktop: '1' } : undefined,
    })
    signal.throwIfAborted()
    if (!personal?.channelId) throw new Error('Activate My agent to use Voice.')
    if (personal.spaceId !== spaceId()) throw new Error('Open Desktop in the Space where My agent is active.')
    if (parent.value && parent.value !== personal.channelId) throw new Error('My agent changed. Restart Voice.')
    if (lastVoice && previewOnly && !thread.value) previous.value = { parent: personal.channelId, thread: lastVoice }
    const id = thread.value || personal.channelId
    const { selected, models } = await api<{ selected: string | null; models: AgentModelOption[] }>('/api/channels/' + id + '/agent-model', { signal })
    signal.throwIfAborted()
    const model = models.find(item => item.value === selected)
    modelLabel.value = model ? agentModelLabel(model) : selected || 'Local commands only'
    return { id, selected, channelId: personal.channelId, agentId: personal.agentId }
  }

  async function talk(prompt: string, language: DesktopLanguage, signal: AbortSignal, fallback: () => string) {
    preview?.abort()
    const controller = new AbortController()
    const combined = AbortSignal.any([signal, controller.signal, AbortSignal.timeout(15 * 60_000)])
    active = controller
    actions.value = []
    status.value = 'Connecting'
    try {
      const { id, selected, channelId, agentId } = await resolveAgent(combined)
      combined.throwIfAborted()
      if (!selected) return fallback()
      previous.value = undefined
      parent.value = channelId
      channel.value = id
      // On the second turn, let the socket watcher detach from the parent before checking the thread.
      await nextTick()
      await until(socket.connection).toBe('connected', { timeout: 8000 })
      combined.throwIfAborted()
      if (socket.connection.value !== 'connected' || !enabled.value) throw new Error('Could not connect to My agent.')
      const started = Promise.withResolvers<string>()
      const turn: Turn = {
        clientId: crypto.randomUUID(), signal: combined, start: started.resolve,
        fail: error => controller.abort(error),
      }
      current = turn
      const abort = () => {
        started.reject(combined.reason)
        if (turn.runId) cancelRun(turn.runId)
        else {
          if (cancelled.size >= 32) cancelled.delete(cancelled.values().next().value!)
          cancelled.add(turn.clientId)
        }
      }
      combined.addEventListener('abort', abort, { once: true })
      const startTimer = setTimeout(() => turn.fail(new Error('My agent did not start. Check the conversation.')), 30000)
      try {
        status.value = 'Thinking'
        socket.send({ t: 'message.create', clientId: turn.clientId, content: prompt, desktopLanguage: language })
        const runId = await started.promise
        clearTimeout(startTimer)
        while (true) {
          combined.throwIfAborted()
          const { run, tools } = await api<{ run: Run; tools?: { name: string; status: string }[] }>('/api/agent-runs/' + runId, { query: { view: 'desktop' }, signal: combined })
          combined.throwIfAborted()
          if (run.agentId !== agentId) throw new Error('My agent changed.')
          actions.value = (tools ?? []).map(tool => tool.name.replaceAll('_', ' ') + ' · ' + tool.status)
          thread.value = run.channelId
          if (run.status === 'completed') return run.resultText?.trim() || (language === 'ru' ? 'Готово.' : 'Done.')
          if (run.status !== 'running' && run.status !== 'queued') throw new Error(run.lastError || 'Agent stopped.')
          await new Promise(resolve => setTimeout(resolve, 1500))
        }
      } finally {
        clearTimeout(startTimer)
        combined.removeEventListener('abort', abort)
      }
    } catch (error) {
      if (combined.reason === declined) return language === 'ru' ? 'Запрос остановлен.' : 'Request stopped.'
      throw error
    } finally {
      if (active === controller) {
        active = current = undefined
        status.value = ''
      }
    }
  }
  return { talk, decline, status, thread, parent, modelLabel, actions, previous, resume }
}
