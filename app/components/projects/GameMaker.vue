<script setup lang="ts">
import { useQuery, useQueryClient } from '@tanstack/vue-query'
import type { ProjectBuild } from '~~/shared/factory-builds'

type Turn = { id: string; status: string; text: string; reply?: string }
type Conversation = { projectId: string; turns: Turn[]; builds: ProjectBuild[] }
const props = defineProps<{ projectId: string }>()
const { api } = useApi()
const cache = useQueryClient()
const open = ref(false)
const text = ref('')
const key = ref('')
const sending = ref(false)
const error = ref('')
const endpoint = '/api/factory/games'
const mcp = useRequestURL().origin + '/mcp'
const running = (turn?: Turn) => !!turn && ['queued', 'running'].includes(turn.status)
const query = useQuery({
  queryKey: computed(() => ['game-conversation', props.projectId]),
  queryFn: () => api<Conversation>(endpoint, { method: 'POST', body: { action: 'open', projectId: props.projectId } }),
  enabled: open,
  refetchInterval: q => open.value && running(q.state.data?.turns.at(-1)) ? 5000 : false,
  gcTime: 0,
})
const turns = computed(() => query.data.value?.turns ?? [])
const busy = computed(() => sending.value || running(turns.value.at(-1)))
watch(text, () => { key.value = '' })
watch(() => props.projectId, () => { open.value = false; text.value = ''; error.value = '' })
watch(() => query.data.value?.builds[0]?.id, () => {
  void cache.invalidateQueries({ queryKey: ['project-builds', props.projectId] })
})
async function submit() {
  if (busy.value || !text.value.trim()) return
  sending.value = true
  error.value = ''
  const projectId = props.projectId
  key.value ||= crypto.randomUUID()
  try {
    await api(endpoint, { method: 'POST', body: { action: 'send', projectId, key: key.value, text: text.value.trim() } })
    if (props.projectId !== projectId) return
    text.value = ''
    await query.refetch()
  } catch (e) { error.value = errorMessage(e) }
  finally { sending.value = false }
}
</script>

<template>
  <UModal v-model:open="open" title="Unot Game Maker" description="The same private conversation you use on your phone. Project members can see changes to the game and its design.">
    <UButton label="Game Maker" icon="i-ph-game-controller" color="neutral" variant="outline" />
    <template #body>
      <div class="space-y-4">
        <details class="rounded-lg border border-default px-3 py-2 text-sm">
          <summary class="cursor-pointer">Use Codex or Claude</summary>
          <p class="mt-2">Connect to this Server via MCP. Choose “Select game tools only” when you sign in. Give your assistant the project ID and ask it to read SKILL.md and GAME.md first.</p>
          <code class="mt-2 block select-all break-all">{{ mcp }}</code>
          <code class="block select-all break-all">{{ projectId }}</code>
        </details>
        <LayoutLoadError v-if="query.error.value" message="The conversation did not load." :retry="query.refetch" />
        <p v-else-if="query.isPending.value" role="status">Loading…</p>
        <div v-for="turn in turns" :key="turn.id" class="space-y-2 text-sm">
          <p class="ml-auto max-w-[90%] rounded-xl bg-elevated px-3 py-2 whitespace-pre-wrap wrap-anywhere">{{ turn.text }}</p>
          <p v-if="turn.reply" class="whitespace-pre-wrap wrap-anywhere">{{ turn.reply }}</p>
          <p v-else role="status" class="text-muted">{{ turn.status }}</p>
        </div>
        <p v-if="error" role="alert" class="text-sm text-error">{{ error }}</p>
        <form class="space-y-2" @submit.prevent="submit">
          <UTextarea v-model="text" class="w-full" :disabled="sending" :maxlength="2000" aria-label="Message Game Maker" placeholder="What should friends do together?" />
          <UButton type="submit" label="Send" :loading="sending" :disabled="busy || !text.trim() || !query.data.value" />
        </form>
      </div>
    </template>
  </UModal>
</template>
