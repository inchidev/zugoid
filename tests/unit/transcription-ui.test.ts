// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ref, watch } from 'vue'
import { mount, flushPromises } from '@vue/test-utils'
import AudioTranscript from '../../app/features/attachments/components/AudioTranscript.vue'

const { api, chunks } = vi.hoisted(() => ({ api: vi.fn(), chunks: vi.fn() }))
vi.mock('../../app/composables/useApi', () => ({ useApi: () => ({ api }), errorMessage: (e: Error) => e.message }))
vi.mock('../../app/utils/recording-voice', () => ({ audioChunks: chunks }))

function render(source: string | File) {
  return mount(AudioTranscript, {
    props: { source, draft: typeof source !== 'string' },
    global: { stubs: { UButton: { props: ['label'], template: '<button>{{ label }}</button>' } } },
  })
}
beforeEach(() => {
  vi.stubGlobal('ref', ref)
  vi.stubGlobal('watch', watch)
  vi.stubGlobal('useServer', () => ({ serverId: ref('server') }))
  chunks.mockResolvedValue([{ wav: new Blob(['speech']) }])
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.resetAllMocks()
})
it('transcribes a draft in order, only inserting it into the message on request', async () => {
  const ui = render(new File(['clip'], 'test.wav'))
  expect(api).not.toHaveBeenCalled()
  chunks.mockResolvedValueOnce([{ wav: new Blob(['one']) }, { wav: new Blob(['two']) }])
  api.mockResolvedValueOnce({ text: 'Добрый' }).mockResolvedValueOnce({ text: 'день' })
  await ui.get('button').trigger('click')
  await flushPromises()
  expect(api).toHaveBeenCalledTimes(2)
  expect(api).toHaveBeenCalledWith('/api/servers/server/transcribe', expect.objectContaining({ method: 'POST', retry: 0 }))
  expect(ui.text()).toContain('Добрый день')
  expect(ui.emitted('insert')).toBeUndefined()
  await ui.findAll('button')[1]!.trigger('click')
  expect(ui.emitted('insert')).toEqual([['Добрый день']])
  ui.unmount()
})
it('reads received audio via the file route, drops stale results and never posts a reply', async () => {
  const ui = render('audio-id')
  const done = Promise.withResolvers<{ text: string }>()
  api.mockResolvedValueOnce(new Blob(['clip'])).mockReturnValueOnce(done.promise)
  await ui.get('button').trigger('click')
  await flushPromises()
  expect(api.mock.calls[0]![0]).toBe('/api/files/audio-id')
  await ui.setProps({ source: 'another-id' })
  expect(api.mock.calls[1]![1].signal.aborted).toBe(true)
  done.resolve({ text: 'Old text' })
  await flushPromises()
  expect(ui.text()).not.toContain('Old text')
  api.mockResolvedValueOnce(new Blob(['clip'])).mockResolvedValueOnce({ text: 'New text' })
  await ui.get('button').trigger('click')
  await flushPromises()
  expect(ui.text()).toContain('New text')
  expect(ui.text()).not.toContain('Add to message')
  expect(ui.emitted('insert')).toBeUndefined()
  ui.unmount()
})
it('can retry after a provider failure, and silence costs no requests', async () => {
  const ui = render(new File(['clip'], 'test.wav'))
  api.mockRejectedValueOnce(Error('No transcription model'))
  await ui.get('button').trigger('click')
  await flushPromises()
  expect(ui.text()).toContain('No transcription model')
  chunks.mockResolvedValueOnce([])
  await ui.get('button').trigger('click')
  await flushPromises()
  expect(ui.text()).toContain('No speech detected')
  expect(api).toHaveBeenCalledOnce()
  ui.unmount()
})
