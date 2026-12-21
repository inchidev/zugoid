import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { H3Event } from 'h3'
import { Permission } from '../../shared/permissions'
import { DesktopRequests } from '../../workers/desktop-requests'

const state = vi.hoisted(() => ({ permissions: 0, infer: vi.fn() }))
vi.mock('../../server/utils/guards', () => ({
  requireHumanMember: async () => ({ authorization: { principal: { permissions: state.permissions } } }),
}))
vi.mock('../../server/utils/ai-functions', () => ({ inferAiFunction: state.infer }))
vi.mock('../../server/utils/cf', () => ({
  cf: () => ({ env: {} }),
  fail: (statusCode: number, code: string) => { throw Object.assign(Error(code), { statusCode, code }) },
}))

beforeEach(() => {
  state.permissions = Permission.useAgents
  state.infer.mockReset()
  vi.stubGlobal('defineEventHandler', (fn: unknown) => fn)
  vi.stubGlobal('getRouterParam', () => 'server')
})
afterEach(() => vi.unstubAllGlobals())
async function run(body: unknown) {
  vi.stubGlobal('readBody', async () => body)
  return (await import('../../server/api/servers/[id]/desktop.post')).default({} as H3Event)
}

it('reserves Arrange Desktop inference for the picker', async () => {
  const input = { choices: ['Chat', 'Tasks'], prompt: 'Pick one' }
  state.infer.mockResolvedValueOnce('[0]')
  await expect(run(input)).resolves.toEqual({ indexes: [0] })
  await expect(run({ ...input, mode: 'command' })).rejects.toMatchObject({ statusCode: 400 })
  state.permissions = 0
  await expect(run(input)).rejects.toMatchObject({ statusCode: 403 })
  expect(state.infer).toHaveBeenCalledOnce()
})

const request = { memberId: 'me', runId: 'run', sourceMessageId: 'message', operation: { tool: 'observe_desktop' as const } }
it('accepts a Desktop result only once and only from the initiating socket', async () => {
  const bridge = new DesktopRequests()
  const send = vi.fn()
  const ws = { send } as unknown as WebSocket
  const answer = bridge.request(ws, 'client-id', request)
  const sent = JSON.parse(send.mock.calls[0]![0])
  expect(sent).toMatchObject({ t: 'desktop.request', runId: 'run', operation: request.operation, clientId: 'client-id' })
  const response = { t: 'desktop.result', callId: sent.callId, result: 'other tab' }
  bridge.receive('other-message', response)
  bridge.receive(request.sourceMessageId, { ...response, result: 'active tab' })
  bridge.receive(request.sourceMessageId, response)
  await expect(answer).resolves.toBe('active tab')
  const pending = bridge.request(ws, 'client-id', request)
  bridge.close(request.sourceMessageId)
  await expect(pending).resolves.toBe('Desktop disconnected')
})
