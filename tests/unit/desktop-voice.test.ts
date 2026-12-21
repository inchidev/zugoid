// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import DesktopVoice from '../../app/components/layout/DesktopVoice.vue'

class Microphone {
  static instances: Microphone[]
  lang = ''
  start() { Microphone.instances.push(this) }
  abort = vi.fn()
  onresult!: (event: unknown) => void
  onerror!: (event: { error: string }) => void
  say(transcript: string, isFinal = true) {
    this.onresult({ results: [{ 0: { transcript }, isFinal }] })
  }
}
class Speech {
  constructor(public text: string) {}
  onend!: () => void
}
let view: ReturnType<typeof mount> | undefined
function render(respond: (text: string, lang: string, signal: AbortSignal) => Promise<string>) {
  Microphone.instances = []
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const speak = vi.fn<(speech: Speech) => void>()
  vi.stubGlobal('SpeechRecognition', Microphone)
  vi.stubGlobal('SpeechSynthesisUtterance', Speech)
  vi.stubGlobal('speechSynthesis', { speak, cancel: vi.fn() })
  view = mount(DesktopVoice, {
    props: { respond },
    global: { stubs: { NuxtLink: true, UButton: { template: '<button />' }, UIcon: true, UInput: true } },
  })
  return { panel: view, mic: Microphone.instances[0]!, speak }
}
afterEach(() => {
  view?.unmount()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  localStorage.removeItem('zugoid:desktop:language')
})

it('acts once per final phrase, waits for the reply to finish and stops on a voice command', async () => {
  const respond = vi.fn(async () => 'Готово')
  const { mic, speak, panel } = render(respond)
  expect(mic.lang).toBe('ru-RU')
  mic.say('открой', false)
  expect(respond).not.toHaveBeenCalled()
  mic.say('открой чат')
  mic.say('открой чат')
  await flushPromises()
  expect(respond).toHaveBeenCalledOnce()
  expect(mic.abort).toHaveBeenCalledOnce()
  const speech = speak.mock.calls[0]![0]
  expect(speech.text).toBe('Готово')
  vi.advanceTimersByTime(500)
  expect(Microphone.instances).toHaveLength(1)
  speech.onend()
  vi.advanceTimersByTime(500)
  expect(Microphone.instances).toHaveLength(2)
  Microphone.instances[1]!.say('Стоп.')
  expect(panel.emitted('close')).toHaveLength(1)
  expect(respond).toHaveBeenCalledOnce()
})

it('aborts pending work on Escape and ignores late speech results', async () => {
  const done = Promise.withResolvers<string>()
  const respond = vi.fn((_text: string, _lang: string, _signal: AbortSignal) => done.promise)
  const { mic, panel, speak } = render(respond)
  mic.say('привет')
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
  expect(panel.emitted('close')).toHaveLength(1)
  expect(respond.mock.calls[0]![2].aborted).toBe(true)
  done.resolve('Late answer')
  await flushPromises()
  expect(speak).not.toHaveBeenCalled()
})

it('shows a persistent typed fallback on permission denial and never retries in the background', async () => {
  const { mic, panel } = render(async () => '')
  mic.onerror({ error: 'not-allowed' })
  await flushPromises()
  expect(panel.text()).toContain('Allow microphone')
  expect(panel.find('[aria-label="Desktop command"]').exists()).toBe(true)
  vi.advanceTimersByTime(500)
  expect(Microphone.instances).toHaveLength(1)
})
