<script setup lang="ts">
import { dataTemplates, dataTemplateFields } from '~~/shared/data-templates'
import { useQueryClient } from '@tanstack/vue-query'
import { canvasPath, databasePath, documentPath } from '~~/shared/paths'
import type { DataItemDetail } from '~~/shared/data-items'
import type { DatabaseDTO } from '~~/shared/types'
import { documentCreateGuardKey } from '../../composables/useDocumentCreateGuard'

const { serverId } = useServer()
const { api } = useApi()
const nav = useNavActions()
const route = useRoute()
const qc = useQueryClient()
const toast = useToast()
const storeName = ref('')
const firstTable = ref('')
watch(nav.createStoreOpen, open => {
  if (open) { storeName.value = ''; firstTable.value = '' }
})

async function createStore() {
  if (saving.value || !serverId.value || !storeName.value.trim() || !firstTable.value.trim()) return
  saving.value = true
  try {
    const { id } = await api<{ id: string }>(`/api/servers/${serverId.value}/data-stores`, {
      method: 'POST', body: { name: storeName.value, table: firstTable.value },
    })
    nav.createStoreOpen.value = false
    await qc.invalidateQueries({ queryKey: ['data-resources'] })
    await navigateTo('/databases?store=' + id)
  }
  catch (error) { toast.add({ title: errorMessage(error), color: 'error' }) }
  finally { saving.value = false }
}
const databaseName = ref('')
const databaseTemplate = ref('empty')
const documentGuard = inject(documentCreateGuardKey, null)
const canvasTitle = ref('')
const saving = ref(false)

watch(nav.createDatabaseOpen, open => { if (open) { databaseName.value = ''; databaseTemplate.value = 'empty' } })
watch(nav.createDocumentOpen, open => {
  if (!open) return
  nav.createDocumentOpen.value = false
  void createDocument()
})
watch(nav.createCanvasOpen, open => { if (open) canvasTitle.value = '' })

async function createDatabase() {
  const name = databaseName.value.trim()
  if (!name || !serverId.value || saving.value) return
  saving.value = true
  try {
    const result = await api<{ database: DatabaseDTO }>(`/api/servers/${serverId.value}/databases`, { method: 'POST', body: { name, fields: dataTemplateFields(databaseTemplate.value) } })
    // Close as soon as it exists; open it once the list includes it.
    nav.createDatabaseOpen.value = false
    await Promise.all([qc.invalidateQueries({ queryKey: ['databases'] }), qc.invalidateQueries({ queryKey: ['data-resources'] })])
    await navigateTo(databasePath(result.database.id))
  }
  catch (error) { toast.add({ title: errorMessage(error), color: 'error' }) }
  finally { saving.value = false }
}

async function createDocument() {
  if (!serverId.value || nav.documentCreating.value) return
  nav.documentCreating.value = true
  try {
    if (documentGuard?.value && !await documentGuard.value()) return
    const result = await api<{ item: DataItemDetail }>(`/api/servers/${serverId.value}/items`, { method: 'POST', body: {} })
    qc.setQueryData(['item', result.item.id], result)
    await qc.invalidateQueries({ queryKey: ['data-resources'] })
    await navigateTo(documentPath(result.item.id))
  }
  catch (error) { toast.add({ title: errorMessage(error), color: 'error' }) }
  finally { nav.documentCreating.value = false }
}

async function createCanvas() {
  const title = canvasTitle.value.trim()
  if (!title || !serverId.value || saving.value) return
  saving.value = true
  try {
    const result = await api<{ item: DataItemDetail }>(`/api/servers/${serverId.value}/items`, { method: 'POST', body: { title, kind: 'canvas' } })
    nav.createCanvasOpen.value = false
    await qc.invalidateQueries({ queryKey: ['data-resources'] })
    await navigateTo(canvasPath(result.item.id))
  }
  catch (error) { toast.add({ title: errorMessage(error), color: 'error' }) }
  finally { saving.value = false }
}
</script>

<template>
  <UModal v-model:open="nav.createStoreOpen.value" title="New multi-table database" description="Keep related tables in one database. Add fields and link rows across tables.">
    <template #body>
      <form id="create-store" class="space-y-4" @submit.prevent="createStore">
        <UFormField label="Database name"><UInput v-model="storeName" required autofocus :maxlength="80" placeholder="Sales" class="w-full" /></UFormField>
        <UFormField label="First table"><UInput v-model="firstTable" required :maxlength="80" placeholder="Orders" class="w-full" /></UFormField>
      </form>
    </template>
    <template #footer>
      <UButton color="neutral" variant="ghost" label="Cancel" @click="nav.createStoreOpen.value = false" />
      <UButton type="submit" form="create-store" label="Create database" :loading="saving" :disabled="!storeName.trim() || !firstTable.trim()" />
    </template>
  </UModal>
  <UModal v-if="route.path !== '/databases' || route.query.store" v-model:open="nav.createDatabaseOpen.value" title="Create database">
    <template #body><UFormField label="Name"><UInput v-model="databaseName" autofocus class="w-full" @keyup.enter="createDatabase" /></UFormField><UFormField label="Template" class="mt-4" :description="dataTemplates.find(item => item.value === databaseTemplate)?.description"><USelect v-model="databaseTemplate" :items="dataTemplates" class="w-full" /></UFormField></template>
    <template #footer>
      <UButton color="neutral" variant="ghost" label="Cancel" @click="nav.createDatabaseOpen.value = false" />
      <UButton label="Create" :loading="saving" :disabled="!databaseName.trim()" @click="createDatabase" />
    </template>
  </UModal>

  <UModal v-model:open="nav.createCanvasOpen.value" title="Create canvas">
    <template #body><UFormField label="Title"><UInput v-model="canvasTitle" autofocus class="w-full" @keyup.enter="createCanvas" /></UFormField></template>
    <template #footer>
      <UButton color="neutral" variant="ghost" label="Cancel" @click="nav.createCanvasOpen.value = false" />
      <UButton label="Create" :loading="saving" :disabled="!canvasTitle.trim()" @click="createCanvas" />
    </template>
  </UModal>
</template>
