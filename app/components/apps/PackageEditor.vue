<script setup lang="ts">
import { useQuery, useQueryClient } from '@tanstack/vue-query'
import { packageSchema, type AppPackage } from '~~/shared/app-package'
import type { GadgetDetailDTO } from '~~/shared/gadgets'

const props = defineProps<{ draft: GadgetDetailDTO; views: { label: string; value: string }[]; dirty: boolean }>()
const { api } = useApi()
const { serverId } = useServer()
const qc = useQueryClient()
const toast = useToast()
const base = computed(() => '/api/gadgets/' + props.draft.id + '/package')
const release = computed(() => props.draft.draftSpec.release)
const incoming = shallowRef<AppPackage>()
const sources = ref<Record<string, string>>({})
const receipt = ref('')
const busy = ref(false)
const history = useQuery({
  queryKey: computed(() => ['app-history', props.draft.id, props.draft.publishedVersion]),
  queryFn: () => api<{ releases: { version: number; label: string; digest: string }[] }>(base.value + '?history=1'),
  enabled: computed(() => !!release.value && !!props.draft.publishedVersion),
})
function select(pkg: AppPackage) {
  incoming.value = pkg
  receipt.value = ''
  sources.value = Object.fromEntries(pkg.resources.map(r => {
    const source = props.draft.draftSpec.bindings.find(b => b.id === r.key)?.source
    return [r.key, source ? JSON.stringify([source.databaseId, source.viewId]) : 'new']
  }))
}

async function readFile(event: Event) {
  const control = event.target as HTMLInputElement
  const file = control.files?.[0]
  if (!file) return
  control.value = ''
  incoming.value = undefined
  try {
    if (file.size > 1_000_000) throw new Error('Package exceeds 1 MB')
    const parsed = packageSchema.safeParse(JSON.parse(await file.text()))
    if (!parsed.success) throw new Error(parsed.error.issues[0]?.message)
    select(parsed.data)
  } catch (error) { toast.add({ title: errorMessage(error), color: 'error' }) }
}

async function download(action: 'export' | 'review' | 'game') {
  try {
    const pkg = await api<AppPackage>(base.value)
    if (action === 'review') return select(pkg)
    const link = document.createElement('a')
    link.href = URL.createObjectURL(new Blob([JSON.stringify(action === 'game' ? pkg.unot : pkg)], { type: 'application/json' }))
    link.download = pkg.id + (action === 'game' ? '.unot.json' : '.zugoid.json')
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href), 1000)
  } catch (error) { toast.add({ title: errorMessage(error), color: 'error' }) }
}

async function stage(fromVersion?: number) {
  if (props.dirty || busy.value) return
  busy.value = true
  try {
    const bindings = Object.fromEntries(Object.entries(sources.value).map(([key, value]) => {
      if (value === 'new') return [key, value]
      const [databaseId, viewId] = JSON.parse(value)
      return [key, { databaseId, viewId }]
    }))
    const result = await api<{ gadget: GadgetDetailDTO }>(base.value, { method: 'POST', body: {
      revision: props.draft.draftRevision, ...(fromVersion ? { fromVersion } : {
        package: incoming.value, sources: bindings, match: receipt.value ? JSON.parse(receipt.value) : undefined,
      }),
    } })
    incoming.value = undefined
    qc.setQueryData(['gadget-detail', result.gadget.id], result)
    await Promise.all(['gadgets', 'data-resources'].map(key => qc.invalidateQueries({ queryKey: [key, serverId.value] })))
    toast.add({ title: 'Draft ready for preview', color: 'success' })
  } catch (error) { toast.add({ title: errorMessage(error), color: 'error' }) }
  finally { busy.value = false }
}
</script>

<template>
  <section class="space-y-3 rounded-lg border border-default p-4">
    <div class="flex flex-wrap items-center gap-2">
      <h2 class="mr-auto text-sm font-semibold">App package</h2>
      <UButton v-if="release" label="Review sources" color="neutral" variant="outline" @click="download('review')" />
      <UButton v-if="release" label="Export" color="neutral" variant="outline" @click="download('export')" />
      <UButton v-if="release?.game" label="Unot draft" color="neutral" variant="outline" @click="download('game')" />
      <label class="cursor-pointer rounded-md bg-elevated px-3 py-2 text-sm font-medium">
        {{ release ? 'Import update' : 'Import package' }}
        <input class="sr-only" type="file" accept=".json" @change="readFile">
      </label>
    </div>
    <p v-if="release" class="text-sm text-muted">{{ release.id }} · {{ release.version }} · {{ release.digest.slice(0, 12) }}</p>
    <p v-else class="text-sm text-muted">Import a trusted .zugoid.json file or build a view below.</p>
    <template v-if="incoming">
      <h3 class="font-medium">{{ incoming.id }} · {{ incoming.version }}</h3>
      <p class="text-sm text-muted">Staging replaces draft sources and creates any new tables now. Check the requested access before publishing.</p>
      <div v-for="r in incoming.resources" :key="r.key" class="grid gap-2 sm:grid-cols-2">
        <div class="text-sm">
          {{ r.label }} · {{ ['read', ...r.actions].join(', ') }}
          <p class="text-xs text-muted">{{ r.fields.map(f => f.name).join(', ') }}</p>
        </div>
        <USelectMenu v-model="sources[r.key]" :items="[{ label: 'New table', value: 'new' }, ...views]" value-key="value" />
      </div>
      <UFormField v-if="incoming.unot" label="Unot build receipt (JSON)" hint="Anyone with this link can join">
        <UTextarea v-model="receipt" class="w-full" placeholder="Paste output from scripts/unot-app.mjs" />
      </UFormField>
      <div class="flex gap-2">
        <UButton label="Stage package" :disabled="dirty" :loading="busy" @click="stage()" />
        <UButton label="Cancel" color="neutral" variant="ghost" @click="incoming = undefined" />
      </div>
    </template>
    <template v-else-if="release">
      <p v-for="b in draft.draftSpec.bindings" :key="b.id" class="text-sm">
        {{ b.label }} · {{ views.find(v => v.value === JSON.stringify([b.source.databaseId, b.source.viewId]))?.label || 'Unavailable' }}
        · {{ [...b.operations, ...(b.trash ? ['trash'] : [])].join(', ') }}
      </p>
      <details v-if="history.data.value?.releases.length" class="text-sm">
        <summary class="cursor-pointer">Deployment history</summary>
        <div v-for="entry in history.data.value.releases" :key="entry.version" class="mt-2 flex items-center justify-between">
          <span>v{{ entry.version }} · {{ entry.label }} · {{ entry.digest.slice(0, 12) }}</span>
          <UButton label="Load into draft" variant="soft" :disabled="dirty || busy" @click="stage(entry.version)" />
        </div>
      </details>
    </template>
    <p v-if="dirty" class="text-xs text-muted">Save draft changes before staging.</p>
  </section>
</template>
