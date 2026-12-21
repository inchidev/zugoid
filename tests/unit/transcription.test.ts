import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { H3Event } from 'h3'
import { pcm16Wav, SPEECH_SAMPLE_RATE } from '../../shared/audio'
import { Permission } from '../../shared/permissions'

const state = vi.hoisted(() => ({
  permissions: 0,
  env: { AI: false },
  model: null as string | null,
  quota: vi.fn(), rate: vi.fn(), transcribe: vi.fn(),
}))
vi.mock('../../server/utils/cf', () => ({
  cf: () => ({ env: state.env }),
  fail: (statusCode: number, code: string) => { throw Object.assign(new Error(code), { statusCode }) },
}))
vi.mock('../../server/utils/guards', () => ({
  requireHumanMember: async () => ({ user: { id: 'user' }, authorization: {
    principal: { permissions: state.permissions }, spaces: { ids: ['here', 'there'], active: 'here' },
  } }),
}))
vi.mock('../../server/utils/ai-functions', () => ({ aiFunctionConfig: async () => ({ model: state.model }) }))
vi.mock('../../server/utils/message-service', () => ({ requireRate: state.rate }))
vi.mock('../../server/utils/space-quota', () => ({ requireVoiceQuota: state.quota }))
vi.mock('../../server/utils/task-recordings', () => ({ transcribeRecordingVoice: state.transcribe }))

beforeEach(() => {
  vi.clearAllMocks()
  state.env.AI = true
  state.model = null
  state.permissions = Permission.sendMessages
  state.transcribe.mockResolvedValue([{ text: 'Два' }, { text: 'окна' }])
  vi.stubGlobal('defineEventHandler', (fn: unknown) => fn)
  vi.stubGlobal('getRouterParam', () => 'server')
  vi.stubGlobal('setHeader', vi.fn())
})
afterEach(() => vi.unstubAllGlobals())

const audio = pcm16Wav(new Float32Array(SPEECH_SAMPLE_RATE))
async function transcribe(bytes = audio) {
  vi.stubGlobal('readRawBody', async () => bytes)
  return (await import('../../server/api/servers/[id]/transcribe.post')).default({} as H3Event)
}

it('transcribes chat speech without Task write access and honors an explicit model before Workers AI', async () => {
  state.model = 'chosen'
  await expect(transcribe()).resolves.toEqual({ text: 'Два окна' })
  expect(state.quota).toHaveBeenCalledWith(state.env, 'here')
  expect(state.rate).toHaveBeenCalledOnce()
  expect(state.transcribe).toHaveBeenCalledWith(state.env, 'user', audio, 0, 'configured')
  expect(setHeader).toHaveBeenCalledWith({}, 'Cache-Control', 'private, no-store')
})
it('supports Desktop, falls back to Whisper and never calls an AI after quota denial', async () => {
  state.permissions = Permission.useAgents
  await transcribe()
  expect(state.transcribe).toHaveBeenCalledWith(state.env, 'user', audio, 0, 'auto')
  state.quota.mockRejectedValueOnce(new Error('quota'))
  await expect(transcribe()).rejects.toThrow('quota')
  expect(state.transcribe).toHaveBeenCalledOnce()
})
it('rejects invalid encodings, excessive duration, missing models and denied access before spending quota', async () => {
  const bad = audio.slice()
  bad[22] = 2
  await expect(transcribe(bad)).rejects.toThrow('bad_audio')
  await expect(transcribe(pcm16Wav(new Float32Array(SPEECH_SAMPLE_RATE * 60 + 1)))).rejects.toThrow('bad_audio')
  state.env.AI = false
  await expect(transcribe()).rejects.toThrow('voice_unset')
  state.permissions = 0
  await expect(transcribe()).rejects.toThrow('forbidden')
  expect(state.quota).not.toHaveBeenCalled()
  expect(state.transcribe).not.toHaveBeenCalled()
})
