<script setup lang="ts">
import { sectionLinkLabel, type ServerSectionLink } from '~/composables/useServerSectionViews'
import { triggerHaptic } from '~/utils/haptics'
import { serverNavigationSection, type ServerNavigationSection } from '~~/shared/server-navigation'

const props = defineProps<{
  views: ServerSectionLink[]
  section: ServerNavigationSection | null
  hubOpen: boolean
  hubSection?: ServerNavigationSection | null
  rightPanelOpen?: boolean
}>()
const emit = defineEmits<{
  selectSection: [path: string]
  toggleHub: []
  openHub: [section?: ServerNavigationSection | null]
  selectHubSection: [section: ServerNavigationSection]
  confirmHubSection: [item: ServerSectionLink]
  toggleRightPanel: []
}>()

const stripEl = ref<HTMLElement | null>(null)
const displayedSection = computed(() => (
  props.hubOpen ? (props.hubSection ?? props.section) : props.section
))
const anyOtherUnread = computed(() => props.views.some(view => (
  serverNavigationSection(view.path) !== props.section && (view.dot || view.count)
)))

function isActive(item: ServerSectionLink) {
  return displayedSection.value === serverNavigationSection(item.path)
}

function onToggleHub() {
  triggerHaptic('light')
  emit('toggleHub')
}

function onToggleRightPanel() {
  triggerHaptic('light')
  emit('toggleRightPanel')
}

function onItemClick(event: MouseEvent, item: ServerSectionLink) {
  triggerHaptic('selection')
  const itemSection = serverNavigationSection(item.path)
  if (props.hubOpen) {
    event.preventDefault()
    if (!itemSection) return
    if (itemSection === displayedSection.value) {
      emit('confirmHubSection', item)
    }
    else {
      emit('selectHubSection', itemSection)
    }
    return
  }
  if (itemSection === props.section) {
    event.preventDefault()
    if (props.rightPanelOpen) {
      emit('selectSection', item.path)
    }
    else {
      emit('openHub', itemSection)
    }
    return
  }
  emit('selectSection', item.path)
}

watch(displayedSection, async () => {
  await nextTick()
  const active = stripEl.value?.querySelector<HTMLElement>('[aria-current="page"]')
  active?.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' })
}, { immediate: true })
</script>

<template>
  <nav aria-label="Mobile navigation" class="shrink-0 bg-default px-3 pb-[max(0.5rem,var(--df-safe-area-bottom))] pt-1.5 dark:bg-black">
    <div class="mobile-tab-bar mx-auto flex max-w-[32rem] items-center gap-1 rounded-[1.625rem] p-1">
      <!-- Left: menu / navigation hub toggle -->
      <button
        type="button"
        aria-controls="channel-navigation"
        :aria-label="hubOpen ? 'Close menu' : (anyOtherUnread ? 'Open menu, unread' : 'Open menu')"
        :aria-expanded="hubOpen"
        :data-current="hubOpen || undefined"
        class="mobile-tab relative flex size-10 shrink-0 items-center justify-center rounded-[1.25rem] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary"
        @click="onToggleHub"
      >
        <UIcon name="i-ph-list" class="size-5" aria-hidden="true" />
        <span v-if="!hubOpen && anyOtherUnread" class="absolute end-1.5 top-1.5 size-2 rounded-full bg-error ring-2 ring-default dark:ring-black" aria-hidden="true" />
      </button>

      <!-- Center: scrollable section strip (stays rock-steady whether menu is open or closed) -->
      <ul
        ref="stripEl"
        class="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto [scrollbar-width:none]"
      >
        <li v-for="item in views" :key="item.path" class="shrink-0">
          <NuxtLink
            :to="item.to"
            :aria-current="isActive(item) ? 'page' : undefined"
            :aria-label="sectionLinkLabel(item)"
            :title="item.label"
            class="mobile-tab relative flex size-10 items-center justify-center rounded-[1.25rem] transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary"
            @click="onItemClick($event, item)"
          >
            <UIcon :name="item.icon" class="size-[20px] shrink-0" aria-hidden="true" />
            <span
              v-if="item.count"
              class="absolute -top-0.5 end-0.5 min-w-4 rounded-full bg-error px-1 text-center text-[10px] font-semibold leading-4 text-white ring-2 ring-default dark:ring-black"
              aria-hidden="true"
            >{{ item.count > 99 ? '99+' : item.count }}</span>
            <span
              v-else-if="item.dot"
              class="absolute end-1.5 top-1.5 size-2 rounded-full bg-error ring-2 ring-default dark:ring-black"
              aria-hidden="true"
            />
          </NuxtLink>
        </li>
      </ul>

      <!-- Right: right panel toggle -->
      <button
        type="button"
        :aria-pressed="rightPanelOpen"
        :aria-label="rightPanelOpen ? 'Close right panel' : 'Open right panel'"
        class="mobile-tab relative flex size-10 shrink-0 items-center justify-center rounded-[1.25rem] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary"
        :data-current="rightPanelOpen || undefined"
        @click="onToggleRightPanel"
      >
        <UIcon
          :name="rightPanelOpen ? 'i-ph-sidebar-simple-fill' : 'i-ph-sidebar-simple'"
          class="size-5 -scale-x-100"
          aria-hidden="true"
        />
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
