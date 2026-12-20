<script setup lang="ts">
import { useQuery, useQueryClient } from '@tanstack/vue-query'
import { compareVersions } from '~~/shared/release-version'
import { compactKit, kitManifest, type KitManifest } from '~~/shared/kit'

type Product = { publisher: string; id: string; version: string; revision: number; model: string }
type Plan = {
  state: 'create' | 'update' | 'rollback' | 'current' | 'conflict'
  space: string
  digest: string
  confirmation: { hash: string; expires: number }
  changes: { key: string; field: string; action: 'create' | 'update' | 'keep' | 'conflict' }[]
}

const props = defineProps<{ serverId: string; spaceId: string; name: string }>()
const { api } = useApi()
const qc = useQueryClient()
const toast = useToast()
const post = <T,>(body: object) => api<T>('/api/kits', { method: 'POST', body })
const installed = useQuery({
  queryKey: ['kits', props.serverId, props.spaceId],
  queryFn: () => post<{ kits: Product[] }>({ action: 'list' }),
})
const file = ref<HTMLInputElement>()
const draft = shallowRef<{ manifest: string; kit: KitManifest; rollback: boolean; existing?: Product }>()
const plan = shallowRef<Plan>()
const model = ref('')
const requestId = ref('')
const busy = ref(false)
const error = ref('')
const history = shallowRef<{ product: Product; revisions: Pick<Product, 'revision' | 'version'>[] }>()
const actions = { create: 'Install Kit', update: 'Update Kit', rollback: 'Restore version', current: 'Already installed', conflict: 'Resolve conflicts first' }
const changeLabel = { create: 'Create', update: 'Update', keep: 'Keep local', conflict: 'Conflict' }
const models = useQuery({
  queryKey: ['kit-models', props.serverId],
  queryFn: () => api<{ models: { value: string; label: string }[]; defaultModel: string | null }>(`/api/servers/${props.serverId}/agent-providers/model-options`),
  enabled: computed(() => !!draft.value && !draft.value.existing),
})
async function perform(work: () => Promise<void>) {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try { await work() }
  catch (e) { error.value = errorMessage(e) }
  finally { busy.value = false }
}
function close() {
  draft.value = undefined
  plan.value = undefined
  history.value = undefined
  error.value = ''
}
function open(raw: string, rollback = false) {
  close()
  const manifest = raw.trim()
  let parsed: unknown
  try { parsed = JSON.parse(manifest) } catch { throw new Error('Choose a valid JSON file.') }
  const result = kitManifest.safeParse(parsed)
  if (!result.success || JSON.stringify(parsed) !== compactKit(manifest)) throw new Error('Choose a valid zugoid-kit-v1 JSON file without duplicate keys.')
  const kit = result.data
  const existing = installed.data.value?.kits.find(k => k.publisher === kit.publisher && k.id === kit.id)
  model.value = existing?.model ?? ''
  draft.value = { manifest, kit, rollback, existing }
}
async function selectFile() {
  const source = file.value?.files?.[0]
  if (!file.value || !source) return
  file.value.value = ''
  await perform(async () => {
    if (source.size > 256 * 1024) throw new Error('Choose a Kit up to 256 KiB.')
    open(await source.text())
  })
}
function versions(product: Product) {
  close()
  return perform(async () => {
    const { revisions } = await post<{ revisions: Product[] }>({ action: 'history', publisher: product.publisher, id: product.id })
    history.value = { product, revisions }
  })
}
function exportVersion(product: Product, revision: number, restore = false) {
  return perform(async () => {
    const { manifest } = await post<{ manifest: string }>({ action: 'export', publisher: product.publisher, id: product.id, revision })
    if (restore) return open(manifest, compareVersions(kitManifest.parse(JSON.parse(manifest)).version, product.version) < 0)
    const link = document.createElement('a')
    link.href = URL.createObjectURL(new Blob([manifest], { type: 'application/json' }))
    link.download = product.id + '-r' + revision + '.json'
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href), 1000)
  })
}
function submit() {
  return perform(async () => {
    if (!draft.value || !model.value) return
    const { manifest, rollback } = draft.value
    const intent = { manifest, rollback, model: model.value }
    if (!plan.value) {
      const preview = await post<Plan>({ action: 'plan', ...intent })
      if (preview.space !== props.spaceId) throw new Error('Reopen the selected Space before continuing.')
      requestId.value = crypto.randomUUID()
      plan.value = preview
      return
    }
    if (plan.value.state === 'current' || plan.value.state === 'conflict') return
    const result = await post<{ revision: number }>({ action: 'apply', ...intent, confirmation: plan.value.confirmation, requestId: requestId.value })
    close()
    toast.add({ title: 'Kit installed', description: `Revision ${result.revision} in ${props.name}`, color: 'success' })
    await qc.invalidateQueries({ predicate: q => ['kits', 'channels', 'agents', 'roles', 'members', 'space-members', 'spaces', 'space-admin', 'space-usage'].includes(String(q.queryKey[0])) })
  })
}
</script>

<template>
  <section class="space-y-3">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <h2 class="text-sm font-semibold text-highlighted">Kits</h2>
      <input ref="file" type="file" hidden accept=".json,application/json" @change="selectFile">
      <UButton label="Import Kit" icon="i-ph-upload-simple" size="sm" color="neutral" variant="outline" :disabled="busy || !installed.data.value" @click="file?.click()" />
    </div>
    <p v-if="installed.isError.value" class="text-sm text-error">Could not load installed Kits.</p>
    <p v-else-if="!installed.data.value?.kits.length" class="text-sm text-muted">Install Agents and private channels from a local Kit file.</p>
    <div v-for="item in installed.data.value?.kits" :key="item.publisher + '/' + item.id" class="flex items-center justify-between gap-2">
      <div class="min-w-0"><p class="truncate text-sm font-medium">{{ item.id }} · {{ item.version }}</p><p class="truncate text-xs text-muted">{{ item.publisher }}</p></div>
      <UButton size="sm" variant="ghost" color="neutral" label="Versions" :disabled="busy" @click="versions(item)" />
    </div>
    <div v-if="history" class="space-y-2 rounded-lg border border-default p-3">
      <p class="text-sm font-medium">{{ history.product.id }} · Version history</p>
      <div v-for="row in history.revisions" :key="row.revision" class="flex flex-wrap items-center gap-2">
        <span class="flex-1 text-sm">{{ row.version }} · r{{ row.revision }}</span>
        <UButton size="xs" color="neutral" variant="ghost" label="Export" :disabled="busy" @click="exportVersion(history.product, row.revision)" />
        <UButton v-if="row.version !== history.product.version" size="xs" color="neutral" variant="outline" label="Review restore" :disabled="busy" @click="exportVersion(history.product, row.revision, true)" />
      </div>
      <UButton size="xs" variant="ghost" color="neutral" label="Close" :disabled="busy" @click="close" />
    </div>
    <form v-if="draft" class="space-y-3 rounded-lg border border-default p-4 text-sm" @submit.prevent="submit">
      <p class="break-words font-medium">{{ draft.kit.publisher }} / {{ draft.kit.id }} · {{ draft.kit.version }}</p>
      <p class="text-muted">Review this file before applying it to {{ name }}. The publisher is unverified. New Agents start paused. Updates retain each Agent’s current status.</p>
      <div v-for="item in draft.kit.resources" :key="item.key" class="break-words">
        <template v-if="item.kind === 'agent'">
          <p class="font-medium">{{ item.name }} · Agent</p>
          <template v-for="role in draft.kit.inputs" :key="role.key">
            <p v-if="role.kind === 'localRole' && role.key === item.roleRef" class="text-xs text-muted">{{ role.permissions.join(' · ') }}</p>
          </template>
          <details class="mt-1"><summary class="cursor-pointer">Instructions</summary><p class="mt-1 max-h-48 overflow-auto whitespace-pre-wrap">{{ item.instructions }}</p></details>
        </template>
        <template v-else>
          <p class="font-medium">#{{ item.name }} · Private channel</p>
          <p class="text-muted">{{ item.topic }}</p>
          <p class="text-xs text-muted">Members · You<template v-for="access in draft.kit.requestedAccess" :key="access.subjectRef + access.targetRef"><template v-if="access.targetRef === item.key"> · {{ draft.kit.resources.find(r => r.key === access.subjectRef)?.name }}</template></template></p>
        </template>
      </div>
      <UFormField v-if="!draft.existing" label="Agent model">
        <USelect v-model="model" placeholder="Choose a model" :items="models.data.value?.models ?? []" :loading="models.isLoading.value" :disabled="busy || !!plan" class="w-full" />
        <p v-if="!models.isLoading.value && !models.data.value?.models.length" class="text-xs text-muted">Configure a model with tools in Agent settings first.</p>
      </UFormField>
      <p v-else class="break-all text-xs text-muted">Model · {{ model }}</p>
      <div v-if="plan" class="space-y-1">
        <p v-for="change in plan.changes" :key="change.key + change.field">{{ changeLabel[change.action] }} · {{ change.key }} / {{ change.field }}</p>
        <p v-if="plan.state === 'conflict'" class="text-warning">Local edits conflict with this version. Review those fields before importing again.</p>
        <p class="break-all font-mono text-xs text-muted">SHA-256 {{ plan.digest }}</p>
      </div>
      <div class="flex flex-wrap justify-end gap-2">
        <UButton label="Cancel" variant="ghost" color="neutral" :disabled="busy" @click="close" />
        <UButton type="submit" :label="plan ? actions[plan.state] : 'Review plan'" :loading="busy" :disabled="!model || plan?.state === 'conflict' || plan?.state === 'current'" />
      </div>
    </form>
    <p v-if="error" role="alert" class="text-sm text-error">{{ error }}</p>
  </section>
</template>
