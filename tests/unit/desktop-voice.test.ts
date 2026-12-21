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
let view: ReturnType<typeof mount> | undefined
function render(respond: (text: string, lang: string, signal: AbortSignal) => Promise<string>) {
  Microphone.instances = []
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const speak = vi.fn()
  vi.stubGlobal('SpeechRecognition', Microphone)
  vi.stubGlobal('SpeechSynthesisUtterance', vi.fn())
  vi.stubGlobal('speechSynthesis', { speak, cancel: vi.fn() })
  view = mount(DesktopVoice, {
    props: { respond },
    global: { stubs: { NuxtLink: true, LayoutDesktopDictation: true, UButton: { template: '<button />' }, UIcon: true, UInput: true } },
  })
  return { panel: view, mic: Microphone.instances[0]!, speak }
}
afterEach(() => {
  view?.unmount()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  localStorage.removeItem('zugoid:desktop:language')
})

it('acts once per final phrase, shows the reply silently and resumes listening until stopped', async () => {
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
  expect(panel.text()).toContain('Готово')
  expect(speak).not.toHaveBeenCalled()
  vi.advanceTimersByTime(500)
  expect(Microphone.instances).toHaveLength(2)
  Microphone.instances[1]!.say('Стоп.')
  expect(panel.emitted('close')).toHaveLength(1)
  expect(respond).toHaveBeenCalledOnce()
})

it('shows errors silently and resumes listening for another command', async () => {
  const { mic, speak, panel } = render(async () => { throw new Error('Connection lost') })
  mic.say('покажи задачи')
  await flushPromises()
  expect(panel.text()).toContain('Connection lost')
  expect(speak).not.toHaveBeenCalled()
  vi.advanceTimersByTime(500)
  expect(Microphone.instances).toHaveLength(2)
})

it('aborts pending work on Escape and ignores late replies', async () => {
  const done = Promise.withResolvers<string>()
  const respond = vi.fn((_text: string, _lang: string, _signal: AbortSignal) => done.promise)
  const { mic, panel, speak } = render(respond)
  mic.say('привет')
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
  expect(panel.emitted('close')).toHaveLength(1)
  expect(respond.mock.calls[0]![2].aborted).toBe(true)
  done.resolve('Late answer')
  await flushPromises()
  vi.advanceTimersByTime(500)
  expect(Microphone.instances).toHaveLength(1)
  expect(panel.text()).not.toContain('Late answer')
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

it('requires explicit consent, discards speech during confirmation and drops full access on pause', async () => {
  const respond = vi.fn(async () => 'OK')
  const { mic, panel } = render(respond)
  const full = () => panel.get('[label="Full access"]')
  expect(panel.get('[label="Ask first"]').attributes('aria-pressed')).toBe('true')
  await full().trigger('click')
  expect(mic.abort).toHaveBeenCalledOnce()
  mic.say('включи полный доступ')
  expect(respond).not.toHaveBeenCalled()
  await panel.get('[label="Cancel"]').trigger('click')
  expect(full().attributes('aria-pressed')).toBe('false')
  await full().trigger('click')
  await panel.get('[label="Enable full access"]').trigger('click')
  expect(full().attributes('aria-pressed')).toBe('true')
  await panel.get('[aria-label="Pause voice"]').trigger('click')
  expect(panel.emitted('update:access')).toEqual([['full'], ['ask']])
  await panel.get('[aria-label="Resume voice"]').trigger('click')
  expect(full().attributes('aria-pressed')).toBe('false')
})

it('does not upgrade an in-flight turn or accept voice commands as permission grants', async () => {
  const done = Promise.withResolvers<string>()
  const { mic, panel } = render(() => done.promise)
  mic.say('Full access')
  await flushPromises()
  expect(panel.get('[label="Full access"]').attributes('disabled')).toBeDefined()
  expect(panel.emitted('update:access')).toBeUndefined()
  expect(panel.find('[label="Enable full access"]').exists()).toBe(false)
  done.resolve('OK')
})

it('accepts only stop or cancellation while busy, ignores late replies and listens again', async () => {
  const done = Promise.withResolvers<string>()
  const respond = vi.fn((_text: string, _lang: string, _signal: AbortSignal) => done.promise)
  const { mic, panel } = render(respond)
  mic.say('Посмотри задачи')
  vi.advanceTimersByTime(500)
  const interrupt = Microphone.instances[1]!
  interrupt.say('Отправь сообщение')
  interrupt.say('Отмена', false)
  expect(respond).toHaveBeenCalledOnce()
  expect(respond.mock.calls[0]![2].aborted).toBe(false)
  interrupt.say('Отмена.')
  expect(respond.mock.calls[0]![2].aborted).toBe(true)
  done.resolve('Late')
  await flushPromises()
  expect(panel.text()).toContain('Запрос остановлен.')
  expect(panel.text()).not.toContain('Late')
  vi.advanceTimersByTime(500)
  expect(Microphone.instances).toHaveLength(3)
  expect(panel.emitted('close')).toBeUndefined()
})
