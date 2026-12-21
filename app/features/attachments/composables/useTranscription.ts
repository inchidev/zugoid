import { onBeforeUnmount, ref } from 'vue'
import { audioChunks } from '~/utils/recording-voice'
import { useApi, errorMessage } from '~/composables/useApi'
import { MAX_AUDIO_RECORDING_MS } from '~~/shared/audio'
import { MAX_ATTACHMENT_BYTES } from '~~/shared/mime'

export function useTranscription() {
  const { api } = useApi()
  const progress = ref('')
  const problem = ref('')
  const transcript = ref('')
  let current: AbortController | undefined

  function reset() {
    current?.abort()
    current = undefined
    progress.value = problem.value = transcript.value = ''
  }
  onBeforeUnmount(reset)

  async function transcribe(serverId: string, source: File | string) {
    if (current) return
    reset()
    const controller = new AbortController()
    current = controller
    const { signal } = controller
    progress.value = 'Reading audio…'
    try {
      const file = typeof source === 'string'
        ? await api<Blob>('/api/files/' + encodeURIComponent(source), { responseType: 'blob', signal })
        : source
      signal.throwIfAborted()
      if (file.size > MAX_ATTACHMENT_BYTES) throw new Error('Audio file is too large.')
      const chunks = await audioChunks(await file.arrayBuffer(), MAX_AUDIO_RECORDING_MS / 1000)
      if (!chunks) throw new Error('This browser could not decode the audio.')
      if (!chunks.length) throw new Error('No speech detected.')
      const parts = []
      for (const [index, chunk] of chunks.entries()) {
        signal.throwIfAborted()
        progress.value = chunks.length === 1 ? 'Transcribing…' : `Transcribing ${index + 1}/${chunks.length}…`
        const result = await api<{ text: string }>('/api/servers/' + serverId + '/transcribe', {
          method: 'POST', body: chunk.wav, headers: { 'Content-Type': 'audio/wav' }, signal, retry: 0,
        })
        parts.push(result.text)
      }
      signal.throwIfAborted()
      const text = parts.join(' ').trim()
      if (!text) throw new Error('No speech detected.')
      transcript.value = text
      return text
    } catch (err) {
      if (!signal.aborted) problem.value = errorMessage(err)
    } finally {
      if (current === controller) {
        current = undefined
        progress.value = ''
      }
    }
  }
  return { transcribe, progress, transcript, problem, reset }
}
