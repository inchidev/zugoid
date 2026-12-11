<script setup lang="ts">
import { serverNavigationSection } from '~~/shared/server-navigation'

/**
 * The 48px bar at the top of every Server page. On phones it carries the
 * button for the current section menu, and on every page without its own
 * conversation right panel it offers the global Assistant & Context panel (`⌘.`).
 */
defineProps<{
  title?: string
  /** The page's place under its Space, instead of a plain title. */
  crumbs?: { label: string; to?: string }[]
  icon?: string
  loading?: boolean
}>()

const ui = useUiStore()
const isMobile = useIsMobile()
const route = useRouter().currentRoute
const showsGlobalPanelButton = computed(() => {
  const path = route.value.path
  const section = serverNavigationSection(path)
  if (!section || section === 'chat') return false
  if (section === 'agents' && path !== '/agents' && path !== '/agents/mine') return false
  return true
})
const panelOpen = computed(() => isMobile.value ? ui.mobilePane === 'assistant' : Boolean(ui.globalRightPanelOpen))

function togglePanel() {
  if (isMobile.value) {
    ui.mobilePane = ui.mobilePane === 'assistant' ? 'chat' : 'assistant'
  }
  else {
    ui.toggleGlobalRightPanel?.()
  }
}
</script>

<template>
  <header class="df-top-row z-10 flex shrink-0 items-center gap-2 border-b border-default bg-default px-3 md:px-4">
    <LayoutMobileMenuButton />
    <slot name="leading">
      <UIcon v-if="icon" :name="icon" class="size-5 shrink-0 text-muted" :class="{ 'hidden md:block': crumbs }" />
    </slot>
    <slot name="title">
      <USkeleton v-if="loading" class="h-4 w-28" />
      <LayoutBreadcrumbs v-else-if="crumbs" :items="crumbs" />
      <h1 v-else class="min-w-0 truncate text-[15px] font-semibold text-highlighted">{{ title }}</h1>
    </slot>
    <slot name="meta" />
    <div class="ms-auto flex min-w-0 shrink-0 items-center gap-1">
      <slot name="actions" />
      <UTooltip v-if="showsGlobalPanelButton" :text="panelOpen ? 'Close side panel (⌘.)' : 'Open My agent & context (⌘.)'">
        <UButton
          :icon="panelOpen ? 'i-ph-sidebar-simple-fill' : 'i-ph-sidebar-simple'"
          :ui="{ leadingIcon: '-scale-x-100' }"
          color="neutral"
          :variant="panelOpen ? 'soft' : 'ghost'"
          size="sm"
          square
          :class="ui.mobileNavigationMode === 'bar' ? 'hidden md:inline-flex' : 'inline-flex'"
          :aria-label="panelOpen ? 'Close side panel' : 'Open side panel'"
          :aria-pressed="panelOpen"
          @click="togglePanel"
        />
      </UTooltip>
    </div>
  </header>
</template>
