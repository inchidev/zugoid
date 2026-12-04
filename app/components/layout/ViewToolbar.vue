<script setup lang="ts" generic="T extends string">
const model = defineModel<T>({ required: true })

defineProps<{
  items: ReadonlyArray<{ value: T; label: string; icon?: string }>
  label: string
}>()
</script>

<template>
  <div class="flex min-w-0 shrink-0 flex-wrap items-center gap-1 border-b border-default px-4 py-2">
    <div class="flex min-w-0 max-w-full items-center gap-1">
      <LayoutSegmentedTabs v-model="model" :items="items" :label="label" />
      <slot name="view-actions" />
    </div>
    <div v-if="$slots.actions" class="ms-auto flex min-w-0 flex-wrap items-center justify-end gap-1">
      <slot name="actions" />
    </div>
  </div>
</template>
