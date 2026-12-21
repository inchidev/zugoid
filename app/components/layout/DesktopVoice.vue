<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { useEventListener } from '@vueuse/core'
import { useSafeLocalStorage } from '~/composables/useSafeLocalStorage'
import { errorMessage } from '~/composables/useApi'
import type { DesktopAccess } from '~/utils/desktop-elements'

type Recognition = {
  lang: string
  interimResults: boolean
  onresult: (event: { results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void
  onerror: (event: { error: string }) => void
  onend: () => void
  start: () => void
  abort: () => void
}
type SpeechWindow = Window & { SpeechRecognition?: new () => Recognition; webkitSpeechRecognition?: new () => Recognition }
const props = defineProps<{
  modelLabel?: string
  activity?: string
  conversation?: string
  review?: { description: string; finish: (yes: boolean) => void }
  respond: (text: string, language: 'ru' | 'en', signal: AbortSignal) => Promise<string>
}>()
const emit = defineEmits<{ close: [] }>()
const access = defineModel<DesktopAccess>('access', { default: 'ask' })
const confirming = ref(false)
const language = useSafeLocalStorage<'ru' | 'en'>('zugoid:desktop:language', 'ru')
const locale = () => language.value === 'ru' ? 'ru-RU' : 'en-US'
const phase = ref<'Listening' | 'Thinking' | 'Speaking' | 'Paused'>('Paused')
const heard = ref('')
const reply = ref('')
const error = ref('')
const typed = ref('')
const typing = ref(false)
const disclosure = 'Your browser may process speech online. My agent receives the transcript.'
let mic: Recognition | undefined
let request: AbortController | undefined
let utterance: SpeechSynthesisUtterance | undefined
let timer: ReturnType<typeof setTimeout> | undefined
let live = false

function disconnect() {
  clearTimeout(timer)
  const current = mic
  mic = undefined
  current?.abort()
}
function pause() {
  live = false
  confirming.value = false
  access.value = 'ask'
  disconnect()
  request?.abort()
  request = undefined
  if (utterance) {
    utterance = undefined
    window.speechSynthesis.cancel()
  }
  phase.value = 'Paused'
}
function requestFullAccess() {
  if (request || utterance || props.review || access.value === 'full') return
  disconnect()
  confirming.value = true
}
function confirmAccess(allow: boolean) {
  if (!confirming.value) return
  confirming.value = false
  if (allow) access.value = 'full'
  if (live) listen()
}
function close() {
  pause()
  emit('close')
}
function retry() {
  if (!live) { phase.value = 'Paused'; return }
  phase.value = 'Listening'
  timer = setTimeout(listen, 300)
}
function listen() {
  if (document.hidden) return pause()
  const browser = window as SpeechWindow
  const Engine = browser.SpeechRecognition ?? browser.webkitSpeechRecognition
  if (!Engine) {
    pause()
    error.value = 'Voice recognition is unavailable here. Type a command or try another browser.'
    return
  }
  live = true
  try {
    const input = new Engine()
    mic = input
    input.lang = locale()
    input.interimResults = true
    input.onresult = event => {
      if (mic !== input) return
      const results = Array.from(event.results)
      heard.value = results.map(item => item[0].transcript).join(' ').trim()
      if (heard.value && results.every(item => item.isFinal)) void submit(heard.value)
    }
    input.onend = () => {
      if (mic !== input) return
      mic = undefined
      retry()
    }
    input.onerror = event => {
      if (mic !== input || event.error === 'no-speech') return
      pause()
      error.value = ['not-allowed', 'service-not-allowed'].includes(event.error)
        ? 'Allow microphone and speech recognition access, then resume or type below.'
        : 'Speech recognition stopped. Resume or type below.'
    }
    phase.value = 'Listening'
    input.start()
  } catch {
    pause()
    error.value = 'Could not start the microphone. Resume or type below.'
  }
}
function speak(text: string) {
  if (!live || !window.speechSynthesis || !window.SpeechSynthesisUtterance) return retry()
  const speech = new SpeechSynthesisUtterance(text)
  utterance = speech
  speech.lang = locale()
  phase.value = 'Speaking'
  speech.onend = speech.onerror = () => {
    if (utterance !== speech) return
    utterance = undefined
    retry()
  }
  window.speechSynthesis.speak(speech)
}
async function submit(text: string) {
  if (!text.trim() || request || utterance || confirming.value) return
  if (/^(?:стоп|хватит|stop|stop listening)[.!?]*$/iu.test(text.trim())) return close()
  disconnect()
  phase.value = 'Thinking'
  error.value = reply.value = typed.value = ''
  heard.value = text.trim()
  const turn = new AbortController()
  request = turn
  try {
    const result = await props.respond(heard.value, language.value, turn.signal)
    if (turn.signal.aborted) return
    reply.value = result
    speak(result.replace(/\[([^\]]+)\]\([^)]+\)/gu, '$1').replace(/[*#`]/gu, '').slice(0, 1200))
  } catch (err) {
    if (turn.signal.aborted) return
    error.value = errorMessage(err)
    speak(language.value === 'ru' ? 'Не удалось выполнить запрос. Подробности на экране.' : 'I could not do that. See the message on screen.')
  } finally {
    if (request === turn) request = undefined
  }
}
function resumeVoice() {
  error.value = ''
  listen()
}
function switchLanguage() {
  const resume = live
  pause()
  language.value = language.value === 'ru' ? 'en' : 'ru'
  if (resume) resumeVoice()
}
useEventListener('keydown', event => {
  if (event.key === 'Escape') { event.preventDefault(); close() }
}, { capture: true })
useEventListener(document, 'visibilitychange', () => { if (document.hidden) close() })
useEventListener('pagehide', close)
onMounted(listen)
onBeforeUnmount(pause)
</script>

<template>
  <section data-private aria-label="Talk to Zug" class="pointer-events-auto w-full max-w-xl space-y-2 rounded-lg bg-accented p-3 shadow-xl">
    <div class="flex items-center gap-2">
      <UButton
        :disabled="confirming"
        :icon="phase === 'Paused' ? 'i-ph-microphone' : 'i-ph-pause-fill'" :aria-label="phase === 'Paused' ? 'Resume voice' : 'Pause voice'"
        :color="phase === 'Paused' ? 'neutral' : 'primary'" @click="phase === 'Paused' ? resumeVoice() : pause()"
      />
      <NuxtLink v-if="conversation" class="text-sm font-semibold hover:underline" :to="conversation" title="Open the conversation" @click="close">My agent ↗</NuxtLink>
      <strong v-else class="text-sm" :title="disclosure">My agent</strong>
      <span class="flex min-w-0 flex-1 items-center gap-1 text-sm text-muted" role="status">
        <UIcon v-if="!confirming && phase !== 'Paused'" name="i-ph-waveform" class="motion-safe:animate-pulse" />
        <span class="truncate">{{ confirming ? 'Paused' : phase === 'Thinking' && activity ? activity : phase }}</span>
      </span>
      <UButton v-if="phase !== 'Paused'" variant="ghost" color="neutral" icon="i-ph-keyboard" aria-label="Type a command" :aria-pressed="typing" @click="typing = !typing" />
      <UButton variant="ghost" color="neutral" :label="language.toUpperCase()" aria-label="Switch voice language" @click="switchLanguage" />
      <UButton variant="ghost" color="neutral" icon="i-ph-x" aria-label="End voice" title="End voice (Esc)" @click="close" />
    </div>
    <div class="flex items-center gap-2">
      <span class="min-w-0 flex-1 truncate text-xs text-muted" :title="modelLabel">{{ modelLabel || 'Loading model…' }}</span>
      <div class="flex shrink-0 gap-1" role="group" aria-label="Desktop access">
        <UButton
          size="xs" color="neutral" :variant="access === 'ask' ? 'soft' : 'ghost'" :aria-pressed="access === 'ask'"
          label="Ask first" title="Ask before reading a window, clicking buttons or editing text"
          @click="confirming ? confirmAccess(false) : access = 'ask'"
        />
        <UButton
          size="xs" :color="access === 'full' ? 'warning' : 'neutral'" :variant="access === 'full' ? 'soft' : 'ghost'"
          :aria-pressed="access === 'full'" label="Full access" :disabled="confirming || phase === 'Thinking' || phase === 'Speaking'"
          @click="requestFullAccess"
        />
      </div>
    </div>
    <div v-if="confirming" role="alert" class="space-y-2 text-sm">
      <p>Until you pause or end Voice, My agent can read windows, click and type as you on this Desktop without asking. This can send messages or delete data. Browser sharing is separate.</p>
      <div class="flex gap-2">
        <UButton label="Enable full access" color="warning" @click="confirmAccess(true)" />
        <UButton label="Cancel" color="neutral" variant="soft" @click="confirmAccess(false)" />
      </div>
    </div>
    <div v-if="review" class="space-y-2 text-sm" role="alert">
      <p class="max-h-28 overflow-auto wrap-anywhere">{{ review.description }}</p>
      <div class="flex gap-2">
        <UButton label="Allow" @click="review.finish(true)" />
        <UButton label="Decline" color="neutral" variant="soft" @click="review.finish(false)" />
      </div>
    </div>
    <div class="max-h-28 overflow-auto text-sm wrap-anywhere" aria-live="polite">
      <p v-if="heard" class="text-muted">{{ heard }}</p>
      <p v-if="reply">{{ reply }}</p>
      <p v-if="error" class="text-warning">{{ error }}</p>
    </div>
    <form v-if="!confirming && (typing || phase === 'Paused')" class="flex gap-2" @submit.prevent="submit(typed)">
      <UInput v-model="typed" class="flex-1" aria-label="Desktop command" :maxlength="500" :placeholder="language === 'ru' ? 'Открой задачи и чат' : 'Open Tasks and Chat'" />
      <UButton type="submit" icon="i-ph-arrow-up" aria-label="Run command" :disabled="!typed.trim() || phase === 'Thinking' || phase === 'Speaking'" />
    </form>
    <p v-if="!confirming && !heard && !error && !typing" class="text-sm">{{ language === 'ru' ? 'Скажи «Открой задачи и чат»' : 'Try “Open Tasks and Chat”' }}</p>
    <p v-if="!heard" class="text-xs text-muted">{{ disclosure }}</p>
  </section>
</template>
