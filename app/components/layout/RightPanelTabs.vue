<script setup lang="ts">
import type { RightPanelTab } from '~~/shared/types'

const props = defineProps<{ browser?: boolean }>()
const model = defineModel<RightPanelTab>({ required: true })

const tabs = computed<Array<{ value: RightPanelTab; label: string }>>(() => [
  { value: 'members', label: 'Members' },
  { value: 'threads', label: 'Threads' },
  { value: 'pins', label: 'Pins' },
  { value: 'files', label: 'Files' },
  ...(props.browser ? [{ value: 'browser' as const, label: 'Browser' }] : []),
])
</script>

<template>
  <LayoutSegmentedTabs
    v-model="model"
    :items="tabs"
    label="Right panel views"
    :class="{ '[&_[role=tab]]:px-1 md:[&_[role=tab]]:px-1.5': browser }"
  />
</template>
