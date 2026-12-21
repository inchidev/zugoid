<script setup lang="ts">
import { formatAudioDuration } from '~~/shared/audio'
import { useAudioRecorder } from '~/features/attachments/composables/useAudioRecorder'
import { useTranscription } from '~/features/attachments/composables/useTranscription'

const props = defineProps<{ serverId: string }>()
const emit = defineEmits<{ text: [value: string]; cancel: [] }>()
const { transcribe, progress, problem } = useTranscription()
const { recording, elapsedMs, start, stop } = useAudioRecorder({
  compressed: () => true,
  async onRecorded(file) {
    const text = await transcribe(props.serverId, file)
    if (text) emit('text', text)
  },
  onError(message) { problem.value = message },
  onLimit() {},
})
onMounted(start)
</script>

<template>
  <div class="space-y-1">
    <p class="text-xs text-muted">The Server’s speech provider will transcribe the recording. Review the text before sending.</p>
    <div class="flex items-center gap-2 text-sm">
      <span class="flex-1" role="status">{{ problem || progress || (recording ? 'Recording ' + formatAudioDuration(elapsedMs) : 'Starting microphone…') }}</span>
      <UButton v-if="recording" size="sm" label="Transcribe" @click="stop" />
      <UButton size="sm" variant="ghost" color="neutral" label="Cancel" @click="emit('cancel')" />
    </div>
  </div>
</template>
