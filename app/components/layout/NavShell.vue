<script setup lang="ts">
import ServerAvatar from '../../../packages/client-ui/ServerAvatar.vue'
import { navigateTo } from '#imports'
import { useQuery, useQueryClient } from '@tanstack/vue-query'
import type { DropdownMenuItem } from '@nuxt/ui'
import type { ChannelCategoryDTO, ChannelDTO, ServerDTO } from '~~/shared/types'
import { sectionLinkLabel, type useServerSectionViews } from '~/composables/useServerSectionViews'
import { Permission } from '~~/shared/permissions'
import { channelPath } from '~~/shared/paths'
import { useClipboard, useMounted } from '@vueuse/core'
import { hasServerNavigationMenu, serverNavigationSection, type ServerNavigationSection } from '~~/shared/server-navigation'
import { MCP_OAUTH_RETURN_QUERY } from '~~/shared/outbound-mcp'
import { publicIconPath } from '~~/shared/server-appearance'

const DESKTOP_PRIMARY_SECTIONS = new Set<ServerNavigationSection>(['inbox', 'chat', 'tasks', 'customers', 'factory', 'agents', 'data'])

const props = defineProps<{
  serverId: string
  navigation: ReturnType<typeof useServerSectionViews>
  showSections: boolean
  mobileHubOpen?: boolean
  mobileHubSection?: ServerNavigationSection | null
}>()
const emit = defineEmits<{
  selectSection: [path: string]
  selectResource: [navigates: boolean]
  closeMobileHub: []
  updateMobileHubSection: [section: ServerNavigationSection]
}>()
const ui = useUiStore()
const isMobile = useIsMobile()
const route = useRouter().currentRoute
const mounted = useMounted()
const compact = computed(() => mounted.value && ui.sectionIconsOnly)
const tooltipPath = ref<string | null>(null)
const desktopMoreOpen = ref(false)

function updateSectionTooltip(path: string, open: boolean) {
  if (open || tooltipPath.value === path) tooltipPath.value = open ? path : null
}
const qc = useQueryClient()
const toast = useToast()
const session = useSessionStore()
const live = useLiveStore()
const nav = useNavActions()
const commands = useCommandPalette()
const { copy } = useClipboard()
const { api, serverUrl } = useApi()

const { membersQ, channels, categories, dmsQ, views, can, showsTasks, showsFactory } = props.navigation
const { activeSpace, canSwitch: hasSpaces, isSpaceAdmin } = useSpaces(() => props.serverId)

const serverQ = useQuery({
  queryKey: computed(() => ['server', props.serverId]),
  queryFn: () => api<{ server: ServerDTO }>(`/api/servers/${props.serverId}`),
  refetchInterval: 60_000,
})
const connectedPath = computed(() => {
  const id = live.currentChannelId
  if (!id) return '/channels'
  const conversation = [...channels.value, ...(dmsQ.data.value?.channels ?? [])].find(item => item.id === id)
  return conversation ? channelPath(conversation) : `/channels/${id}`
})

const section = computed(() => serverNavigationSection(route.value.path))
const hasMenu = computed(() => hasServerNavigationMenu(route.value.path))
function isViewActive(path: string) {
  return section.value === serverNavigationSection(path)
}
function selectResource(event: MouseEvent) {
  emit('selectResource', event.target instanceof Element && Boolean(event.target.closest('a[href]')))
}
const menuTitle = computed(() => {
  if (section.value === 'customers') return 'Mail & Customers'
  return views.value.find(view => isViewActive(view.path))?.label || ''
})
const desktopPrimaryViews = computed(() => views.value.filter(view => {
  const s = serverNavigationSection(view.path)
  return !s || DESKTOP_PRIMARY_SECTIONS.has(s) || isViewActive(view.path)
}))
const desktopMoreViews = computed(() => views.value.filter(view => {
  const s = serverNavigationSection(view.path)
  return Boolean(s && !DESKTOP_PRIMARY_SECTIONS.has(s))
}))
const desktopMoreUnread = computed(() => desktopMoreViews.value.some(view => view.count > 0 || view.dot))
const desktopMoreActive = computed(() => desktopMoreViews.value.some(view => isViewActive(view.path)))
function leaveLiveOnPageExit() {
  if (!live.currentChannelId || !live.inRoom) return
  navigator.sendBeacon?.(`/api/channels/${live.currentChannelId}/live/leave`)
}

watch(() => live.notice, (message) => {
  if (!message) return
  toast.add({ title: message, icon: live.currentKind === 'call' ? 'i-ph-phone-disconnect' : 'i-ph-waveform' })
  live.notice = null
})

onMounted(() => {
  window.addEventListener('pagehide', leaveLiveOnPageExit)
})

onBeforeUnmount(() => {
  window.removeEventListener('pagehide', leaveLiveOnPageExit)
})

const newName = ref('')
const newPrivate = ref(false)
const newMemberIds = ref<string[]>([])
const newCategoryName = ref('')
const inviteUrl = ref('')
const inviting = ref(false)
const creating = ref(false)
const creatingCategory = ref(false)

const categoryOptions = computed(() => [
  { label: 'Uncategorized', value: null },
  ...categories.value.map(category => ({ label: category.name, value: category.id })),
])
const serverName = computed(() => serverQ.data.value?.server.name || '')
const serverIconUrl = computed(() => {
  const server = serverQ.data.value?.server
  if (!server?.iconR2Key) return undefined
  return serverUrl(`${publicIconPath}?v=${encodeURIComponent(server.updatedAt)}`)
})
const canOpenServerSettings = computed(() => isSpaceAdmin.value || [
  Permission.useAgents,
  Permission.useExternalTools,
  Permission.manageServer,
  Permission.manageAgents,
  Permission.manageChannels,
  Permission.manageRoles,
  Permission.invite,
  Permission.kick,
].some(flag => can(flag)))
watchEffect(() => { nav.canOpenServerSettings.value = canOpenServerSettings.value })
watch([mounted, canOpenServerSettings, () => route.value.query[MCP_OAUTH_RETURN_QUERY]], ([ready, allowed, result]) => {
  if (ready && allowed && typeof result === 'string') nav.openServerSettings('tools')
}, { immediate: true })

// In an app: the device's Server list. A Server's page never learns what else is on it.
const showServers = import.meta.client ? window.__ZUGOID_NATIVE_SHOW_SERVERS__ : undefined
const switchServer = import.meta.client ? window.__ZUGOID_NATIVE_SWITCH_SERVER__ : undefined
const toggleNativeRail = import.meta.client ? window.__ZUGOID_NATIVE_TOGGLE_RAIL__ : undefined
const nativeRailShown = ref(import.meta.client ? Boolean(window.__ZUGOID_NATIVE_RAIL_SHOWN__) : false)
function onNativeRailEvent(event: Event) {
  nativeRailShown.value = Boolean((event as CustomEvent<boolean>).detail)
}
onMounted(() => { window.addEventListener('zugoid:native-rail', onNativeRailEvent) })
onBeforeUnmount(() => { window.removeEventListener('zugoid:native-rail', onNativeRailEvent) })

const serverLinks = useServerLinks()
// A Server rail already carries the Zugoid mark, right beside this one.
const showZugoid = useShowZugoid()
const railShown = computed(() => nativeRailShown.value || serverLinks.links.value.length > 0)
const serverItems = computed<DropdownMenuItem[][]>(() => {
  const servers: DropdownMenuItem[] = []
  if (switchServer) {
    servers.push({ label: 'Switch Server…', icon: 'i-ph-arrows-left-right', kbds: ['meta', 'shift', 'k'], onSelect: () => { void switchServer() } })
  }
  if (toggleNativeRail) {
    servers.push({
      label: nativeRailShown.value ? 'Hide Server Rail' : 'Show Server Rail',
      icon: 'i-ph-sidebar-simple',
      kbds: ['meta', 'alt', 's'],
      onSelect: () => { void toggleNativeRail().then(visible => { nativeRailShown.value = visible }) },
    })
  }
  if (showServers) {
    servers.push({ label: 'All Servers', icon: 'i-ph-squares-four', onSelect: () => { void showServers() } })
  }
  else {
    servers.push({ label: 'Add a Server', icon: 'i-ph-squares-four', onSelect: () => { serverLinks.adding.value = true } })
  }
  const invite: DropdownMenuItem[] = can(Permission.invite) && session.health?.authMode !== 'access'
    ? [{ label: 'Invite People', icon: 'i-ph-user-plus', color: 'primary', onSelect: () => { emit('closeMobileHub'); nav.inviteOpen.value = true } }]
    : []
  const manage: DropdownMenuItem[] = []
  if (can(Permission.manageChannels)) {
    manage.push(
      { label: 'Create Channel', icon: 'i-ph-hash', onSelect: () => { emit('closeMobileHub'); nav.openCreateChannel(categories.value[0]?.id ?? null) } },
      { label: 'Create Category', icon: 'i-ph-folder-plus', onSelect: () => { emit('closeMobileHub'); nav.createCategoryOpen.value = true } },
    )
  }
  if (can(Permission.manageAgents)) manage.push({ label: 'Create Agent', icon: 'i-ph-robot', onSelect: () => { emit('closeMobileHub'); nav.createAgentOpen.value = true } })
  if (canOpenServerSettings.value) {
    manage.push({ label: 'Server settings', icon: 'i-ph-gear', onSelect: () => { emit('closeMobileHub'); nextTick(() => { nav.openServerSettings() }) } })
  }
  // A page with no menu pane has no header to hold the search button.
  const search: DropdownMenuItem[] = [{ label: 'Search and commands', icon: 'i-ph-magnifying-glass', kbds: ['meta', 'k'], onSelect: () => { emit('closeMobileHub'); nextTick(() => { commands.show() }) } }]
  return [search, servers, invite, manage].filter(group => group.length)
})

async function createChannel() {
  if (!newName.value.trim()) return
  creating.value = true
  try {
    const res = await api<{ channel: ChannelDTO }>(`/api/servers/${props.serverId}/channels`, {
      method: 'POST',
      body: {
        name: newName.value.trim().toLowerCase().replace(/\s+/g, '-'),
        type: 'text',
        visibility: newPrivate.value ? 'private' : 'server',
        categoryId: nav.createChannelCategoryId.value,
        memberIds: newPrivate.value ? newMemberIds.value : undefined,
      },
    })
    await qc.invalidateQueries({ queryKey: ['channels', props.serverId] })
    nav.createChannelOpen.value = false
    newName.value = ''
    newPrivate.value = false
    newMemberIds.value = []
    await navigateTo(channelPath(res.channel))
  }
  finally {
    creating.value = false
  }
}

async function createCategory() {
  const name = newCategoryName.value.trim()
  if (!name) return
  creatingCategory.value = true
  try {
    const res = await api<{ category: ChannelCategoryDTO }>(`/api/servers/${props.serverId}/categories`, {
      method: 'POST',
      body: { name },
    })
    await qc.invalidateQueries({ queryKey: ['channels', props.serverId] })
    newCategoryName.value = ''
    nav.createCategoryOpen.value = false
    nav.openCreateChannel(res.category.id)
  }
  finally {
    creatingCategory.value = false
  }
}

async function makeInvite() {
  inviting.value = true
  try {
    const res = await api<{ invite: { code: string; url: string } }>(`/api/servers/${props.serverId}/invites`, { method: 'POST', body: {} })
    inviteUrl.value = serverUrl(res.invite.url)
  }
  catch (err) {
    toast.add({ title: errorMessage(err), color: 'error' })
    nav.inviteOpen.value = false
  }
  finally {
    inviting.value = false
  }
}

async function copyInvite() {
  if (!inviteUrl.value) return
  await copy(inviteUrl.value)
  toast.add({ title: 'Invite copied', color: 'success' })
}

watch(nav.inviteOpen, (open) => {
  if (open) {
    inviteUrl.value = ''
    void makeInvite()
  }
})
</script>

<template>
  <div class="relative flex h-full min-h-0 w-full select-none flex-col">
    <!-- Mobile: swipeable section menus controlled by the single bottom bar -->
    <LayoutMobileArcHub
      v-if="isMobile"
      :server-id="serverId"
      :navigation="navigation"
      :server-name="serverName"
      :server-icon-url="serverIconUrl"
      :server-items="serverItems"
      :can-open-server-settings="canOpenServerSettings"
      :open="Boolean(mobileHubOpen)"
      :active-section="mobileHubSection ?? section"
      @close="emit('closeMobileHub')"
      @select-resource="emit('selectResource', $event)"
      @update:active-section="emit('updateMobileHubSection', $event)"
    />

    <!-- Desktop: clean 2-column sidebar (section rail + resource menu), no duplicate server icon -->
    <div v-else class="flex min-h-0 flex-1">
      <div class="flex min-h-0 w-[72px] flex-none flex-col bg-muted pt-[var(--df-safe-area-top)] dark:bg-black">
        <div class="flex shrink-0 items-center justify-center px-1 pt-1">
          <UDropdownMenu :items="serverItems" :ui="{ content: 'w-60' }">
            <button
              type="button"
              class="group relative flex h-12 w-full shrink-0 items-center justify-center rounded-lg focus-visible:outline-2 focus-visible:outline-primary"
              :aria-label="serverName ? `Server menu, ${serverName}` : 'Server menu'"
              :title="serverName || 'Server menu'"
            >
              <!-- When the optional native Server Rail is visible beside us, don't duplicate the server avatar. -->
              <span v-if="nativeRailShown" class="flex size-9 items-center justify-center rounded-lg text-muted transition-colors hover:bg-elevated hover:text-highlighted group-data-[state=open]:bg-accented group-data-[state=open]:text-highlighted">
                <UIcon name="i-ph-sliders-horizontal" class="size-5" aria-hidden="true" />
              </span>
              <span v-else class="server-avatar relative flex size-10 items-center justify-center rounded-xl transition-colors group-data-[state=open]:bg-accented">
                <UAvatar v-if="serverIconUrl" size="lg" :src="serverIconUrl" :alt="serverName" class="size-8 rounded-lg" />
                <ServerAvatar v-else-if="railShown || !showZugoid" :name="serverName || 'Server'" class="size-8 rounded-lg bg-accented text-xs" />
                <BrandLogo v-else size="xl" alt="" />
                <UIcon name="i-ph-caret-down" class="absolute -bottom-0.5 -end-0.5 size-3 rounded-full bg-muted text-muted" aria-hidden="true" />
              </span>
            </button>
          </UDropdownMenu>
        </div>
        <LayoutSpaceSwitcher :server-id="serverId" />

        <nav
          aria-label="Server views"
          class="min-h-0 flex-1 overflow-y-auto overscroll-contain px-1 py-2"
          @keydown.esc="tooltipPath = null"
        >
          <div v-if="membersQ.isPending.value" class="space-y-1" aria-label="Loading views" aria-busy="true">
            <div
              v-for="index in (compact ? 8 : 6)"
              :key="index"
              class="flex w-full flex-col items-center justify-center gap-1.5"
              :class="compact ? 'min-h-11' : 'aspect-square min-h-12'"
            >
              <USkeleton class="size-5" />
              <USkeleton class="h-2 w-10" :class="{ hidden: compact }" />
            </div>
          </div>
          <UButton v-else-if="membersQ.error.value" icon="i-ph-arrow-clockwise" color="neutral" variant="ghost" aria-label="Retry loading views" class="min-h-11 w-full justify-center rounded-lg" @click="membersQ.refetch()" />
          <ul v-else class="space-y-1">
            <li v-for="item in desktopPrimaryViews" :key="item.path">
              <UTooltip
                :text="item.label"
                :disabled="!compact"
                :open="compact && tooltipPath === item.path"
                :content="{ side: 'right' }"
                @update:open="updateSectionTooltip(item.path, $event)"
              >
                <NuxtLink
                  :to="item.to"
                  :aria-current="isViewActive(item.path) ? 'page' : undefined"
                  :aria-label="sectionLinkLabel(item)"
                  class="group relative flex w-full min-w-0 flex-col items-center justify-center gap-1 rounded-lg px-0.5 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary"
                  :class="[
                    compact ? 'min-h-11' : 'aspect-square min-h-12',
                    isViewActive(item.path)
                      ? 'bg-accented text-highlighted'
                      : 'text-muted hover:bg-elevated hover:text-default',
                  ]"
                  @click="emit('selectSection', item.path)"
                >
                  <UIcon :name="item.icon" class="size-[22px] shrink-0" aria-hidden="true" />
                  <span class="max-w-full truncate text-[11px] font-medium leading-3" :class="{ 'sr-only': compact }">{{ item.label }}</span>
                  <span v-if="item.count" class="absolute end-1 top-1 min-w-4 rounded-full bg-error px-1 text-center text-[10px] font-semibold leading-4 text-white" aria-hidden="true">{{ item.count > 99 ? '99+' : item.count }}</span>
                  <span v-else-if="item.dot" class="absolute end-2.5 top-1.5 size-2 rounded-full bg-error" aria-hidden="true" />
                </NuxtLink>
              </UTooltip>
            </li>
            <li v-if="desktopMoreViews.length">
              <UPopover v-model:open="desktopMoreOpen" :content="{ side: 'right', align: 'end', sideOffset: 8 }">
                <button
                  type="button"
                  aria-label="More sections"
                  class="group relative flex w-full min-w-0 flex-col items-center justify-center gap-1 rounded-lg px-0.5 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary"
                  :class="[
                    compact ? 'min-h-11' : 'aspect-square min-h-12',
                    desktopMoreOpen || desktopMoreActive
                      ? 'bg-accented text-highlighted'
                      : 'text-muted hover:bg-elevated hover:text-default',
                  ]"
                >
                  <UIcon name="i-ph-dots-three" class="size-[22px] shrink-0" aria-hidden="true" />
                  <span class="max-w-full truncate text-[11px] font-medium leading-3" :class="{ 'sr-only': compact }">More</span>
                  <span v-if="desktopMoreUnread" class="absolute end-2.5 top-1.5 size-2 rounded-full bg-error" aria-hidden="true" />
                </button>
                <template #content>
                  <nav aria-label="More sections" class="w-48 p-1.5">
                    <ul class="space-y-0.5">
                      <li v-for="item in desktopMoreViews" :key="item.path">
                        <NuxtLink
                          :to="item.to"
                          class="flex items-center gap-2.5 rounded-md px-2.5 py-2 text-sm transition-colors"
                          :class="isViewActive(item.path) ? 'bg-accented font-medium text-highlighted' : 'text-default hover:bg-elevated'"
                          @click="desktopMoreOpen = false; emit('selectSection', item.path)"
                        >
                          <UIcon :name="item.icon" class="size-4 shrink-0 text-muted" aria-hidden="true" />
                          <span class="min-w-0 flex-1 truncate">{{ item.label }}</span>
                          <span v-if="item.count" class="min-w-4 rounded-full bg-error px-1 text-center text-[10px] font-semibold leading-4 text-white">{{ item.count > 99 ? '99+' : item.count }}</span>
                          <span v-else-if="item.dot" class="size-2 rounded-full bg-error" />
                        </NuxtLink>
                      </li>
                    </ul>
                  </nav>
                </template>
              </UPopover>
            </li>
          </ul>
        </nav>
      </div>

      <div
        v-if="hasMenu"
        class="flex min-h-0 min-w-0 flex-1 flex-col bg-muted dark:bg-black"
      >
        <header class="df-top-row flex shrink-0 items-center gap-1.5 border-b border-default px-3">
          <UDropdownMenu v-if="!nativeRailShown && serverName" :items="serverItems" :ui="{ content: 'w-60' }">
            <button
              type="button"
              class="flex min-w-0 max-w-[75%] items-center gap-1 rounded-md px-1 py-0.5 text-start hover:bg-elevated focus-visible:outline-2 focus-visible:outline-primary"
              :title="`${serverName} — ${menuTitle}`"
            >
              <span class="min-w-0 truncate text-sm font-semibold text-highlighted">{{ menuTitle }}</span>
              <UIcon name="i-ph-caret-down" class="size-3 shrink-0 text-muted" aria-hidden="true" />
            </button>
          </UDropdownMenu>
          <h2 v-else tabindex="-1" data-nav-heading class="min-w-0 flex-1 truncate text-sm font-semibold text-highlighted outline-none">{{ menuTitle }}</h2>
          <UButton icon="i-ph-magnifying-glass" color="neutral" variant="ghost" class="ms-auto size-8 justify-center" aria-label="Search and commands (Ctrl or Command K)" title="Search and commands" @click="commands.show()" />
        </header>
        <div class="min-h-0 flex-1 overflow-y-auto overscroll-contain py-3" @click.capture="selectResource">
          <nav v-if="section === 'chat'" aria-label="Conversations" class="space-y-4">
            <LayoutChatNav :server-id="serverId" />
            <LayoutDirectMessages :server-id="serverId" kind="human" />
          </nav>
          <LayoutInboxNav v-else-if="section === 'inbox'" :server-id="serverId" />
          <LayoutAgentsNav v-else-if="section === 'agents'" :server-id="serverId" />
          <LayoutTasksNav v-else-if="section === 'tasks' && showsTasks" :server-id="serverId" />
          <LayoutFactoryNav v-else-if="section === 'factory' && showsFactory" :server-id="serverId" />
          <LayoutDatabasesNav v-else-if="section === 'data' && can(Permission.readData)" :server-id="serverId" />
          <LayoutGadgetsNav v-else-if="section === 'apps' && (can(Permission.useGadgets) || can(Permission.manageGadgets))" :server-id="serverId" />
          <LayoutCustomersNav v-else-if="section === 'customers'" />
          <LayoutMediaNav v-else-if="section === 'media'" />
          <div v-else-if="section === 'browser'" id="browser-section-nav" />
        </div>
      </div>
    </div>
    <div
      class="hidden shrink-0 flex-col bg-muted px-2 py-2 pb-[max(0.5rem,var(--df-safe-area-bottom))] md:flex dark:bg-black"
    >
      <UButton
        v-if="live.connection === 'connected' && live.currentChannelId"
        :icon="live.currentKind === 'call' ? 'i-ph-phone' : 'i-ph-waveform'"
        :label="hasMenu ? (live.currentTitle || 'Live') : undefined"
        :aria-label="`Return to ${live.currentTitle || 'live conversation'}`"
        color="success"
        variant="soft"
        class="mb-1 min-w-0"
        :class="{ 'justify-center': !hasMenu }"
        :ui="{ label: 'truncate' }"
        @click="navigateTo(connectedPath)"
      />
      <LayoutUserPanel :compact="!hasMenu" />
    </div>
    <SettingsAgentEditorModal v-if="can(Permission.manageAgents)" v-model:open="nav.createAgentOpen.value" :server-id="serverId" />
    <ProjectsCreateModal v-if="can(Permission.manageProjects)" v-model:open="nav.createProjectOpen.value" :server-id="serverId" />
    <ProjectsCreateBoardModal v-if="can(Permission.manageTasks)" :server-id="serverId" />
    <SettingsServerSettings v-if="canOpenServerSettings" v-model:open="nav.serverSettingsOpen.value" v-model:section="nav.serverSettingsSection.value" :server-id="serverId" />

    <UModal v-model:open="nav.createChannelOpen.value" title="Create Channel">
      <template #body>
        <div class="space-y-4">
          <UFormField label="Channel name" class="w-full">
            <UInput v-model="newName" placeholder="new-channel" autofocus class="w-full" @keyup.enter="createChannel" />
          </UFormField>
          <UFormField label="Category">
            <USelect v-model="nav.createChannelCategoryId.value" :items="categoryOptions" class="w-full" />
          </UFormField>
          <UCheckbox v-model="newPrivate" label="Private channel" />
          <UFormField v-if="newPrivate" label="Members">
            <div class="max-h-40 space-y-2 overflow-y-auto rounded-md border border-default p-3">
              <UCheckbox
                v-for="member in membersQ.data.value?.members ?? []"
                :key="member.user.id"
                :model-value="newMemberIds.includes(member.user.id)"
                :label="member.nickname || member.user.displayName"
                @update:model-value="(checked) => newMemberIds = checked
                  ? [...new Set([...newMemberIds, member.user.id])]
                  : newMemberIds.filter((id) => id !== member.user.id)"
              />
            </div>
          </UFormField>
        </div>
      </template>
      <template #footer>
        <UButton color="neutral" variant="ghost" label="Cancel" @click="nav.createChannelOpen.value = false" />
        <UButton label="Create Channel" :loading="creating" :disabled="!newName.trim()" @click="createChannel" />
      </template>
    </UModal>

    <UModal v-model:open="nav.createCategoryOpen.value" title="Create Category">
      <template #body>
        <UFormField label="Category name" class="w-full">
          <UInput v-model="newCategoryName" placeholder="Category" autofocus class="w-full" @keyup.enter="createCategory" />
        </UFormField>
      </template>
      <template #footer>
        <UButton color="neutral" variant="ghost" label="Cancel" @click="nav.createCategoryOpen.value = false" />
        <UButton label="Create Category" :loading="creatingCategory" :disabled="!newCategoryName.trim()" @click="createCategory" />
      </template>
    </UModal>

    <UModal v-model:open="nav.inviteOpen.value" :title="hasSpaces && activeSpace ? `Invite people to ${activeSpace.name}` : 'Invite people'" description="Share this link. Anyone with it can join.">
      <template #body>
        <USkeleton v-if="inviting" class="h-9" />
        <UInput v-else v-model="inviteUrl" readonly class="w-full">
          <template #trailing>
            <UButton size="xs" label="Copy" @click="copyInvite" />
          </template>
        </UInput>
      </template>
    </UModal>
    <LiveIncomingCall />
  </div>
</template>

<style scoped>
/* The rail's hover language does not paint filled boxes behind avatars, and the
   accent square also matched the avatar's own background. Hover and open states
   morph the avatar radius instead. */
.server-avatar img {
  border-radius: 0.5rem;
  transition: border-radius 150ms ease;
}

.group:hover .server-avatar img,
.group[data-state='open'] .server-avatar img {
  border-radius: 0.25rem;
}
</style>
