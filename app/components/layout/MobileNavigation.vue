<script setup lang="ts">
import { sectionLinkLabel, type ServerSectionLink } from '~/composables/useServerSectionViews'
import { serverNavigationSection, type ServerNavigationSection } from '~~/shared/server-navigation'

const props = defineProps<{
  views: ServerSectionLink[]
  section: ServerNavigationSection | null
  showSections: boolean
  rightPanelOpen?: boolean
}>()
const emit = defineEmits<{
  selectSection: [path: string]
  openHub: [section?: ServerNavigationSection | null]
  toggleRightPanel: []
}>()

const stripEl = ref<HTMLElement | null>(null)
const anyOtherUnread = computed(() => props.views.some(view => (
  serverNavigationSection(view.path) !== props.section && (view.dot || view.count)
)))

function isActive(item: ServerSectionLink) {
  return !props.showSections && props.section === serverNavigationSection(item.path)
}

function onItemClick(event: MouseEvent, item: ServerSectionLink) {
  const itemSection = serverNavigationSection(item.path)
  if (isActive(item)) {
    event.preventDefault()
    emit('openHub', itemSection)
    return
  }
  emit('selectSection', item.path)
}

watch(() => props.section, async () => {
  await nextTick()
  const active = stripEl.value?.querySelector<HTMLElement>('[aria-current="page"]')
  active?.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' })
}, { immediate: true })
</script>

<template>
  <nav aria-label="Mobile navigation" class="shrink-0 px-3 pb-[max(0.5rem,var(--df-safe-area-bottom))] pt-1.5">
    <div class="mobile-tab-bar mx-auto flex max-w-[32rem] items-center gap-1 rounded-[1.625rem] p-1">
      <!-- Left: Arc Hub trigger -->
      <button
        type="button"
        aria-controls="channel-navigation"
        :aria-label="anyOtherUnread ? 'Open navigation hub, unread' : 'Open navigation hub'"
        :aria-expanded="showSections"
        class="mobile-tab relative flex size-10 shrink-0 items-center justify-center rounded-[1.25rem] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary"
        @click="emit('openHub', section)"
      >
        <UIcon name="i-ph-squares-four" class="size-5" aria-hidden="true" />
        <span v-if="anyOtherUnread" class="absolute end-2 top-2 size-1.5 rounded-full bg-primary" aria-hidden="true" />
      </button>

      <!-- Center: scrollable section оглавление (active expands with label; tap active to open Hub) -->
      <ul
        ref="stripEl"
        class="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto [scrollbar-width:none]"
      >
        <li v-for="item in views" :key="item.path" class="shrink-0">
          <NuxtLink
            :to="item.to"
            :aria-current="isActive(item) ? 'page' : undefined"
            :aria-label="sectionLinkLabel(item)"
            class="mobile-tab relative flex h-10 items-center justify-center gap-1.5 rounded-[1.25rem] transition-all focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary"
            :class="isActive(item) ? 'px-3' : 'w-10'"
            @click="onItemClick($event, item)"
          >
            <UIcon :name="item.icon" class="size-[19px] shrink-0" aria-hidden="true" />
            <span v-if="isActive(item)" class="whitespace-nowrap text-xs font-semibold leading-none">{{ item.label }}</span>
            <span
              v-if="item.count"
              class="absolute -top-0.5 end-0.5 min-w-3.5 rounded-full bg-primary px-1 text-center text-[9px] leading-3.5 text-inverted"
              aria-hidden="true"
            >{{ item.count > 99 ? '99+' : item.count }}</span>
            <span
              v-else-if="item.dot"
              class="absolute end-1.5 top-1.5 size-1.5 rounded-full bg-primary"
              aria-hidden="true"
            />
          </NuxtLink>
        </li>
      </ul>

      <!-- Right: Global Right Side Panel / Agent sheet trigger -->
      <button
        type="button"
        :aria-pressed="rightPanelOpen"
        aria-label="Open assistant and details panel"
        class="mobile-tab relative flex size-10 shrink-0 items-center justify-center rounded-[1.25rem] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary"
        :data-current="rightPanelOpen || undefined"
        @click="emit('toggleRightPanel')"
      >
        <UIcon name="i-ph-sparkle" class="size-5" aria-hidden="true" />
      </button>
    </div>
  </nav>
</template>

<style scoped>
.mobile-tab-bar {
  background: var(--ui-bg-elevated);
  border: 1px solid var(--ui-border);
  box-shadow: 0 3px 12px rgb(0 0 0 / 0.10);
}

@supports (backdrop-filter: blur(1px)) {
  .mobile-tab-bar {
    background: linear-gradient(
      to bottom,
      color-mix(in oklab, var(--ui-bg-elevated) 66%, transparent),
      color-mix(in oklab, var(--ui-bg-accented) 80%, transparent)
    );
    backdrop-filter: blur(18px) saturate(125%);
  }
}

.mobile-tab {
  color: var(--ui-text-muted);
}

.mobile-tab:is([aria-current="page"], [data-current]) {
  background: var(--ui-bg-inverted);
  color: var(--ui-text-inverted);
  font-weight: 600;
}

@media (prefers-reduced-transparency: reduce) {
  .mobile-tab-bar {
    background: var(--ui-bg-elevated);
    backdrop-filter: none;
  }
}

@media (forced-colors: active) {
  .mobile-tab:is([aria-current="page"], [data-current]) {
    outline: 1px solid Highlight;
    outline-offset: -2px;
  }
}
</style>
