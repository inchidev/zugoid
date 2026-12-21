import { desktopResult, type DesktopRequest, type DesktopEvent } from '../shared/desktop-agent'

export type DesktopBinding = { sourceMessageId: string; clientId: string }

// Only the socket which submitted the spoken message can answer. A pending
// RPC keeps this DO awake. No action is retried after a disconnect or timeout.
export class DesktopRequests {
  private pending = new Map<string, { sourceMessageId: string; finish: (result: string) => void }>()

  async request(socket: WebSocket, clientId: string, input: DesktopRequest) {
    const callId = crypto.randomUUID()
    const event: DesktopEvent = { t: 'desktop.request', clientId, callId, runId: input.runId, operation: input.operation }
    return new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(callId)
        reject(new Error('Desktop did not respond. Ask the person to retry.'))
      }, 25000)
      this.pending.set(callId, { sourceMessageId: input.sourceMessageId, finish: result => {
        clearTimeout(timer)
        this.pending.delete(callId)
        resolve(result)
      } })
      try { socket.send(JSON.stringify(event)) } catch { this.close(input.sourceMessageId) }
    })
  }

  receive(sourceMessageId: string, message: unknown) {
    const { callId, result } = desktopResult.parse(message)
    const pending = this.pending.get(callId)
    if (pending?.sourceMessageId === sourceMessageId) pending.finish(result)
  }

  close(sourceMessageId: string) {
    for (const pending of this.pending.values()) {
      if (pending.sourceMessageId === sourceMessageId) pending.finish('Desktop disconnected')
    }
  }
}
