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
  let preview: AbortController | undefined
  let current: Turn | undefined
  let active: AbortController | undefined
  const declined = new Error('Desktop permission declined')
  // End the turn so a model retry cannot repeatedly ask for the same permission.
  function decline(signal: AbortSignal) {
    if (current?.signal === signal) current.fail(declined)
  }
  const socket = useChannelSocket(channel, receive)

  watch(enabled, (open, _, onCleanup) => {
    active?.abort()
    parent.value = thread.value = channel.value = status.value = modelLabel.value = ''
    if (!open) return
    const controller = new AbortController()
    preview = controller
    onCleanup(() => controller.abort())
    void resolveAgent(controller.signal).catch(() => {
      if (!controller.signal.aborted) modelLabel.value = 'Model unavailable'
    })
  }, { flush: 'sync' })
  watch(socket.connection, state => {
    if (current && state !== 'connected') current.fail(new Error('Desktop disconnected. Please try again.'))
  })

  function receive(event: ServerMsg) {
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

  async function resolveAgent(signal: AbortSignal) {
    const { personal } = await api<{ personal: Personal | null }>('/api/personal-agent', { signal })
    signal.throwIfAborted()
    if (!personal?.channelId) throw new Error('Activate My agent to use Voice.')
    if (personal.spaceId !== spaceId()) throw new Error('Open Desktop in the Space where My agent is active.')
    if (parent.value && parent.value !== personal.channelId) throw new Error('My agent changed. Restart Voice.')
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
    status.value = 'Connecting'
    try {
      const { id, selected, channelId, agentId } = await resolveAgent(combined)
      combined.throwIfAborted()
      if (!selected) return fallback()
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
        if (turn.runId) void api('/api/agent-runs/' + turn.runId + '/cancel', { method: 'POST' }).catch(() => {})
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
          const { run } = await api<{ run: Run }>('/api/agent-runs/' + runId, { query: { view: 'desktop' }, signal: combined })
          combined.throwIfAborted()
          if (run.agentId !== agentId) throw new Error('My agent changed.')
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
  return { talk, decline, status, thread, parent, modelLabel }
}
