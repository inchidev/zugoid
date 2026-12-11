<script setup lang="ts">
const route = useRoute()
const kind = computed(() => typeof route.query.kind === 'string' ? route.query.kind : 'all')
const rows = [
  { kind: 'all', to: '/saved', icon: 'i-ph-bookmark-simple', label: 'All saved' },
  { kind: 'message', to: '/saved?kind=message', icon: 'i-ph-chat-circle', label: 'Messages' },
  { kind: 'task', to: '/saved?kind=task', icon: 'i-ph-kanban', label: 'Tasks' },
  { kind: 'item', to: '/saved?kind=item', icon: 'i-ph-file-text', label: 'Pages' },
] as const
</script>

<template>
  <ul class="px-2">
    <li v-for="row in rows" :key="row.kind">
      <LayoutNavRow :to="row.to" :active="route.path === '/saved' && kind === row.kind">
        <template #leading>
          <UIcon :name="row.icon" class="size-[18px] shrink-0 text-dimmed" />
        </template>
        {{ row.label }}
      </LayoutNavRow>
    </li>
  </ul>
</template>
