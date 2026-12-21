<script setup lang="ts">
import { useTranscription } from '../composables/useTranscription'

const props = defineProps<{ source: File | string; draft?: boolean }>()
const emit = defineEmits<{ insert: [text: string] }>()
const { serverId } = useServer()
const { transcribe, progress, transcript, problem, reset } = useTranscription()
const expanded = ref(true)
const inserted = ref(false)
watch([serverId, () => props.source], () => {
  reset()
  inserted.value = false
  expanded.value = true
}, { flush: 'sync' })
</script>

<template>
  <div data-private class="min-w-0 px-2 pb-1 text-sm">
    <div class="flex flex-wrap items-center gap-1">
      <UButton
        v-if="!transcript" size="xs" color="neutral" variant="ghost" :disabled="!serverId"
        :label="progress ? 'Cancel' : problem ? 'Try again' : 'Transcribe'"
        title="Process this audio with the Server’s speech provider. Only you see the result."
        @click="progress ? reset() : transcribe(serverId, source)"
      />
      <UButton v-else size="xs" color="neutral" variant="ghost" :aria-expanded="expanded" :label="expanded ? 'Hide transcript' : 'Show transcript'" @click="expanded = !expanded" />
      <UButton
        v-if="draft && transcript && !inserted" size="xs" variant="soft" label="Add to message"
        @click="emit('insert', transcript); inserted = true"
      />
      <span v-if="!draft && expanded && transcript" class="text-xs text-muted">Only you</span>
      <span v-if="progress" class="text-xs text-muted" role="status">{{ progress }}</span>
    </div>
    <p v-if="problem" role="alert" class="text-xs text-warning">{{ problem }}</p>
    <p v-if="expanded && transcript" class="max-h-40 select-text overflow-y-auto px-1.5 pb-1 whitespace-pre-line wrap-anywhere">{{ transcript }}</p>
  </div>
</template>
