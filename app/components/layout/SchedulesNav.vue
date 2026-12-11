<script setup lang="ts">
const route = useRoute()
const status = computed(() => typeof route.query.status === 'string' ? route.query.status : 'current')
const rows = [
  { status: 'current', to: '/schedules', icon: 'i-ph-clock', label: 'Current' },
  { status: 'active', to: '/schedules?status=active', icon: 'i-ph-play-circle', label: 'Active' },
  { status: 'paused', to: '/schedules?status=paused', icon: 'i-ph-pause-circle', label: 'Paused' },
  { status: 'blocked', to: '/schedules?status=blocked', icon: 'i-ph-warning-circle', label: 'Blocked' },
  { status: 'history', to: '/schedules?status=history', icon: 'i-ph-clock-counter-clockwise', label: 'History' },
] as const
</script>

<template>
  <ul class="px-2">
    <li v-for="row in rows" :key="row.status">
      <LayoutNavRow :to="row.to" :active="route.path === '/schedules' && status === row.status">
        <template #leading>
          <UIcon :name="row.icon" class="size-[18px] shrink-0 text-dimmed" />
        </template>
        {{ row.label }}
      </LayoutNavRow>
    </li>
  </ul>
</template>
