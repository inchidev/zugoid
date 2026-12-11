<script setup lang="ts" generic="T extends string">
/**
 * Full-width Nuxt UI link tabs whose active line sits on the container's bottom border.
 * For a second row of choices under these, use `UTabs variant="pill"` so the two never look alike.
 */
const model = defineModel<T>({ required: true })

const props = defineProps<{
  items: ReadonlyArray<{ value: T; label: string; icon?: string; count?: number }>
  label: string
}>()

const tabItems = computed(() => props.items.map(item => ({
  label: item.label,
  value: item.value,
  icon: item.icon,
  badge: item.count !== undefined ? { label: String(item.count), color: 'neutral' as const, variant: 'soft' as const } : undefined,
})))
</script>

<template>
  <UTabs
    v-model="model"
    :items="tabItems"
    :content="false"
    variant="link"
    color="neutral"
    size="sm"
    :aria-label="label"
    data-no-drawer-swipe
    :ui="{
      root: 'h-full w-full min-w-0 gap-0',
      list: 'h-full w-full border-b-0 mb-0 p-0',
      trigger: 'h-full grow rounded-none px-2.5',
      indicator: 'bottom-0 h-[2px] bg-inverted',
      trailingBadge: 'tabular-nums',
    }"
  />
</template>
