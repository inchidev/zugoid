<script setup lang="ts">
import { useQuery, useQueryClient } from '@tanstack/vue-query'
import { packageSchema, type AppPackage } from '~~/shared/app-package'
import type { GadgetDetailDTO } from '~~/shared/gadgets'

const props = defineProps<{ draft: GadgetDetailDTO; views: { label: string; value: string }[]; dirty: boolean }>()
const { api } = useApi()
const { serverId } = useServer()
const qc = useQueryClient()
const toast = useToast()
const route = useRoute()
onMounted(() => {
  if (route.query.unot === 'failed') toast.add({ title: 'Unot sign-in failed or was cancelled', color: 'error' })
})
const base = computed(() => '/api/gadgets/' + props.draft.id + '/package')
const release = computed(() => props.draft.draftSpec.release)
const incoming = ref<AppPackage>()
const emit = defineEmits<{ blocked: [value: boolean] }>()
const unot = computed(() => '/api/gadgets/' + props.draft.id + '/unot')
const remoteId = ref('')
const file = ref<keyof NonNullable<AppPackage['unot']>['files']>('client/main.ts')
const gameFiles = ['client/main.ts', 'client/style.css', 'server.ts', 'shared.ts'] as const
const connection = useQuery({
  queryKey: computed(() => ['app-unot', props.draft.id]),
  queryFn: () => api<{ connected: boolean; studio: boolean }>(unot.value, { method: 'POST', body: { action: 'status' } }),
  enabled: computed(() => !release.value || release.value.game),
  refetchOnWindowFocus: true,
})
const connected = computed(() => connection.data.value?.connected)
const studio = computed(() => connection.data.value?.studio)
const sources = ref<Record<string, string>>({})
const busy = ref(false)
watchEffect(() => emit('blocked', Boolean(incoming.value || busy.value || (release.value?.game && !connected.value))))
const history = useQuery({
  queryKey: computed(() => ['app-history', props.draft.id, props.draft.publishedVersion]),
  queryFn: () => api<{ releases: { version: number; label: string; digest: string }[] }>(base.value + '?history=1'),
  enabled: computed(() => !!release.value && !!props.draft.publishedVersion),
})
function select(pkg: AppPackage) {
  incoming.value = pkg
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

async function syncDraft(gadget: GadgetDetailDTO) {
  incoming.value = undefined
  qc.setQueryData(['gadget-detail', gadget.id], { gadget })
  await Promise.all(['gadgets', 'data-resources'].map(key => qc.invalidateQueries({ queryKey: [key, serverId.value] })))
  toast.add({ title: 'Draft ready for preview', color: 'success' })
}

async function game(action: 'connect' | 'disconnect' | 'load', id?: string) {
  if (busy.value || props.dirty) return
  busy.value = true
  try {
    const result = await api<{ authorizationUrl?: string; gadget?: GadgetDetailDTO }>(unot.value, {
      method: 'POST', body: action === 'load' ? { action, id, revision: props.draft.draftRevision } : { action },
    })
    if (result.authorizationUrl) window.location.assign(result.authorizationUrl)
    else if (result.gadget) await syncDraft(result.gadget)
    else await connection.refetch()
  } catch (error) { toast.add({ title: errorMessage(error), color: 'error' }) }
  finally { busy.value = false }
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
        package: incoming.value, sources: bindings,
      }),
    } })
    await syncDraft(result.gadget)
  } catch (error) { toast.add({ title: errorMessage(error), color: 'error' }) }
  finally { busy.value = false }
}
</script>

<template>
  <section class="space-y-3 rounded-lg border border-default p-4">
    <div v-if="!incoming" class="flex flex-wrap items-center gap-2">
      <h2 class="mr-auto text-sm font-semibold">App package</h2>
      <UButton v-if="release" :label="release.game ? 'Edit game' : 'Edit package'" color="neutral" variant="outline" @click="download('review')" />
      <UButton v-if="release" label="Export" color="neutral" variant="outline" @click="download('export')" />
      <UButton v-if="release?.game" label="Export game files" color="neutral" variant="outline" @click="download('game')" />
      <label class="cursor-pointer rounded-md bg-elevated px-3 py-2 text-sm font-medium">
        {{ release ? 'Import update' : 'Import package' }}
        <input class="sr-only" type="file" accept=".json" @change="readFile">
      </label>
    </div>
    <p v-if="release && !incoming && !release.gameOnly" class="break-all text-sm text-muted">{{ release.id }} · {{ release.version }} · {{ release.digest.slice(0, 12) }}</p>
    <p v-if="!release && !incoming" class="text-sm text-muted">Import a trusted .zugoid.json file or build a view below.</p>
    <section v-if="(!release || release.game) && !incoming" class="space-y-2 border-t border-default pt-3">
      <div class="flex flex-wrap items-center gap-2 text-sm">
        <UIcon name="i-ph-game-controller" class="size-5" />
        <strong>Unot multiplayer</strong>
        <UBadge v-if="connected" color="success" variant="subtle">{{ studio ? 'Studio' : 'Personal' }} · dev</UBadge>
        <span v-if="release?.match" class="text-muted">{{ release.match.id }} · v{{ release.match.version }}</span>
        <UButton v-if="!studio && !connection.isPending.value" class="ml-auto" :label="connected ? 'Disconnect' : 'Connect Unot'" variant="outline" :disabled="dirty || busy" @click="game(connected ? 'disconnect' : 'connect')" />
      </div>
      <p v-if="studio && !connected" class="text-sm text-muted">The studio connection owner can publish from this Space.</p>
      <p v-else class="text-sm text-muted">Publish sends the title and four game files to Unot dev. Anyone with the invite can play for seven days.</p>
      <div v-if="connected" class="flex flex-wrap items-center gap-2">
        <UButton v-if="!release" label="Start from SDK" :disabled="dirty || busy" @click="game('load')" />
        <UInput v-if="!release?.match" v-model.trim="remoteId" aria-label="Unot draft ID" placeholder="Unot draft ID" />
        <UButton :label="release?.match ? 'Replace draft with latest Unot version' : 'Import draft'" variant="soft" :disabled="dirty || busy || !(release?.match || remoteId)" @click="game('load', release?.match?.id ?? remoteId)" />
      </div>
    </section>
    <template v-if="incoming">
      <h3 class="flex items-center gap-2 font-medium">
        <UIcon :name="incoming.unot ? 'i-ph-game-controller' : 'i-ph-package'" class="size-5" />
        {{ incoming.unot ? 'Unot multiplayer' : incoming.id }}
      </h3>
      <p v-if="incoming.resources.length" class="text-sm text-muted">Staging replaces draft sources and creates any new tables now. Check the requested access before publishing.</p>
      <div v-for="r in incoming.resources" :key="r.key" class="grid gap-2 sm:grid-cols-2">
        <div class="text-sm">
          {{ r.label }} · {{ ['read', ...r.actions].join(', ') }}
          <p class="text-xs text-muted">{{ r.fields.map(f => f.name).join(', ') }}</p>
        </div>
        <USelectMenu v-model="sources[r.key]" :items="[{ label: 'New table', value: 'new' }, ...views]" value-key="value" />
      </div>
      <div class="flex flex-wrap gap-3">
        <UFormField v-if="incoming.unot" label="Game title" class="min-w-48 flex-1">
          <UInput v-model="incoming.unot.title" class="w-full" :maxlength="48" />
        </UFormField>
        <UFormField label="Package version"><UInput v-model="incoming.version" /></UFormField>
      </div>
      <template v-if="incoming.unot">
        <div class="flex flex-wrap gap-1">
          <UButton v-for="path in gameFiles" :key="path" :label="path" :aria-pressed="file === path" color="neutral" :variant="file === path ? 'subtle' : 'ghost'" size="sm" @click="file = path" />
        </div>
        <UTextarea v-model="incoming.unot.files[file]" class="w-full" :rows="16" :spellcheck="false" :ui="{ base: 'font-mono text-xs' }" :aria-label="file" />
      </template>
      <details v-if="incoming.html">
        <summary class="cursor-pointer text-sm">HTML interface</summary>
        <UTextarea v-model="incoming.html" class="w-full" :rows="12" :spellcheck="false" :ui="{ base: 'font-mono text-xs' }" aria-label="HTML interface" />
      </details>
      <details v-for="h in incoming.handlers" :key="h.name">
        <summary class="cursor-pointer text-sm">{{ h.name }} · reads {{ h.reads.join(', ') || 'nothing' }} {{ h.write ? '· ' + h.write.action + ' ' + h.write.source : '' }}</summary>
        <UTextarea v-model="h.code" class="w-full" :rows="8" :spellcheck="false" :ui="{ base: 'font-mono text-xs' }" :aria-label="h.name" />
      </details>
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
      <p v-for="field in release.additions" :key="field.id" class="text-sm text-warning">
        On publish · Add {{ field.source }}.{{ field.name }} ({{ field.type }})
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
