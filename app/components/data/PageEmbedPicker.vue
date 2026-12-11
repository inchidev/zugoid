<script setup lang="ts">
import type { Editor } from '@tiptap/core'
import { useQuery } from '@tanstack/vue-query'
import { Permission } from '~~/shared/permissions'
import { pageEmbed } from '~~/shared/page-embeds'
import type { GadgetListDTO } from '~~/shared/gadgets'
import type { DataResourcesDTO } from '~~/shared/types'
import { viewIcon } from '~/utils/database-fields'
import { insertPageEmbed } from '~/utils/page-embed-extension'

const props = defineProps<{ editor: Editor }>()
const { serverId } = useServer()
const { api } = useApi()
const { can } = useRoleGrants()
const open = ref(false)
defineExpose({ openPicker: () => { open.value = true } })
const resources = useQuery({
  queryKey: computed(() => ['data-resources', serverId.value]),
  queryFn: () => api<DataResourcesDTO>(`/api/servers/${serverId.value}/data-resources`),
  enabled: computed(() => open.value && Boolean(serverId.value)),
})
const apps = useQuery({
  queryKey: computed(() => ['gadgets', serverId.value]),
  queryFn: () => api<GadgetListDTO>(`/api/servers/${serverId.value}/gadgets`),
  enabled: computed(() => open.value && Boolean(serverId.value) && (can(Permission.useGadgets) || can(Permission.manageGadgets))),
})
const choices = computed(() => [
  ...(resources.data.value?.databases ?? []).filter(database => !database.archivedAt)
    .flatMap(database => database.views
      .map(view => ({ label: `${database.name} / ${view.name}`, kind: 'database', layout: view.layout, resourceId: database.id, viewId: view.id }))),
  ...(apps.data.value?.gadgets ?? []).filter(app => app.publishedVersion)
    .map(app => ({ label: app.name, kind: 'app', layout: null, resourceId: app.id, viewId: null })),
])
const query = ref('')
const matches = computed(() => choices.value.filter(choice => choice.label.toLowerCase().includes(query.value.trim().toLowerCase())))

function insert(choice: (typeof choices.value)[number]) {
  const attrs = pageEmbed(choice.kind, choice.resourceId, choice.viewId)
  if (!attrs || !props.editor.isEditable) return
  if (insertPageEmbed(props.editor, attrs)) {
    open.value = false
    query.value = ''
  }
}
</script>

<template>
  <UPopover v-model:open="open">
    <UButton label="Embed" icon="i-ph-layout" color="neutral" variant="ghost" size="xs" />
    <template #content>
      <div class="w-72 max-w-[calc(100vw-2rem)] p-2">
        <UInput v-model="query" placeholder="Find a database view or app" aria-label="Find a database view or app" class="w-full" />
        <div class="mt-1 max-h-64 overflow-y-auto">
          <UButton
            v-for="choice in matches"
            :key="`${choice.resourceId}:${choice.viewId}`"
            :label="choice.label"
            :icon="choice.kind === 'database' ? viewIcon(choice.layout ?? 'table') : 'i-ph-squares-four'"
            color="neutral"
            variant="ghost"
            class="w-full justify-start"
            @click="insert(choice)"
          />
          <p v-if="!matches.length" class="px-2 py-2 text-sm text-muted">{{ resources.isFetching.value || apps.isFetching.value ? 'Loading…' : 'No matching resources' }}</p>
        </div>
      </div>
    </template>
  </UPopover>
</template>
