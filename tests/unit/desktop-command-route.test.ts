import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { H3Event } from 'h3'
import { Permission } from '../../shared/permissions'

const state = vi.hoisted(() => ({ permissions: 0, infer: vi.fn() }))
vi.mock('../../server/utils/guards', () => ({
  requireHumanMember: async () => ({ authorization: { principal: { permissions: state.permissions } } }),
}))
vi.mock('../../server/utils/ai-functions', () => ({ inferAiFunction: state.infer }))
vi.mock('../../server/utils/cf', () => ({
  cf: () => ({ env: {} }),
  fail: (statusCode: number, code: string) => { throw Object.assign(Error(code), { statusCode, code }) },
}))

const request = { mode: 'command', choices: ['Chat', 'Tasks'], open: [0], current: 0, language: 'en',
  prompt: 'Bring the board up too', previous: [{ prompt: 'Show Chat', reply: 'Showing Chat.' }] }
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

it('keeps picker selection separate from conversational commands', async () => {
  state.infer.mockResolvedValueOnce('[0]').mockResolvedValueOnce('{"action":"open","targets":[1]}')
  await expect(run({ choices: request.choices, prompt: 'Pick one' })).resolves.toEqual({ indexes: [0] })
  await expect(run(request)).resolves.toEqual({ action: 'open', targets: [1] })
  expect(state.infer.mock.calls[1]![2]).toBe('desktop.arrange')
  expect(JSON.parse(state.infer.mock.calls[1]![4])).toEqual(request)
})

it('checks permission and rejects unexpected content before inference', async () => {
  state.permissions = 0
  await expect(run(request)).rejects.toMatchObject({ statusCode: 403 })
  state.permissions = Permission.useAgents
  await expect(run({ ...request, screenshot: 'unexpected' })).rejects.toMatchObject({ statusCode: 400 })
  expect(state.infer).not.toHaveBeenCalled()
})

it('rejects out-of-range and executable model suggestions', async () => {
  state.infer.mockResolvedValueOnce('{"action":"close","target":2}').mockResolvedValueOnce('{"action":"open","targets":[0],"url":"/settings"}')
  await expect(run(request)).rejects.toMatchObject({ code: 'invalid_command' })
  await expect(run(request)).rejects.toMatchObject({ code: 'invalid_command' })
})
