<script setup lang="ts">
import { useQuery, useQueryClient } from '@tanstack/vue-query'

definePageMeta({ layout: 'server', middleware: ['auth'] })
type PersonalAgent = { agentId: string; spaceId: string | null; channelId: string | null }

const route = useRoute()
const { serverId } = useServer()
const session = useSessionStore()
const { api } = useApi()
const qc = useQueryClient()
const { spacesQ, spaces, activeSpace, switchTo } = useSpaces(() => serverId.value || '')
const accessible = computed(() => spaces.value.filter(space => space.role && !space.suspended))
const options = computed(() => accessible.value.map(space => ({ label: space.name, value: space.id })))
const setup = computed(() => route.query.setup === '1')
const choice = ref<string>()
const candidate = ref('')
const busy = ref(false)
const failed = ref('')
const personalQ = useQuery({
  queryKey: computed(() => ['personal-agent', serverId.value, session.user?.id]),
  queryFn: () => api<{ personal: PersonalAgent | null; choices: { id: string; name: string; spaceId: string }[] }>('/api/personal-agent'),
  enabled: computed(() => Boolean(serverId.value && session.user)),
})
const personal = computed(() => personalQ.data.value?.personal)
const candidates = computed(() => personalQ.data.value?.choices ?? [])
const candidateOptions = computed(() => [
  { value: '', label: 'Create a personal Agent' },
  ...candidates.value.map(item => ({ value: item.id, label: item.name })),
])
const needsChoice = computed(() => !personal.value && (accessible.value.length > 1 || candidates.value.length > 0))

async function open() {
  if (busy.value) return
  busy.value = true
  failed.value = ''
  try {
    const spaceId = choice.value ?? activeSpace.value?.id ?? accessible.value[0]?.id
    const { personal } = await api<{ personal: PersonalAgent }>('/api/personal-agent', { method: 'POST', body: { spaceId, candidateId: candidate.value || undefined } })
    qc.setQueryData(['personal-agent', serverId.value, session.user?.id], { personal, choices: [] })
    await qc.invalidateQueries({ queryKey: ['dms'] })
    const destination = `/agents/${personal.channelId}${setup.value ? '?setup=1' : ''}`
    if (personal.spaceId && accessible.value.length > 1 && personal.spaceId !== activeSpace.value?.id) switchTo(personal.spaceId, destination)
    else await navigateTo(destination, { replace: true })
  }
  catch (error) { failed.value = errorMessage(error) }
  finally { busy.value = false }
}

watch([() => personalQ.isSuccess.value, () => spacesQ.isSuccess.value], ([agentReady, spacesReady]) => {
  if (agentReady && spacesReady && !needsChoice.value && accessible.value.length) void open()
}, { immediate: true })
</script>

<template>
  <div class="flex h-full min-h-0 flex-col">
    <LayoutPageHeader :title="setup ? 'Set up Server' : 'My agent'" icon="i-ph-sparkle" />
    <LayoutLoadError v-if="personalQ.isError.value || spacesQ.isError.value" message="My agent did not load." :retry="() => { personalQ.refetch(); spacesQ.refetch() }" />
    <LayoutLoadError v-else-if="failed && !needsChoice" :message="failed" :retry="open" />
    <LayoutSkeleton v-else-if="busy || personalQ.isPending.value || spacesQ.isPending.value" variant="nav" :rows="3" class="p-5" />
    <LayoutEmptyState v-else-if="needsChoice" icon="i-ph-sparkle" title="Set up My agent" description="Your agent and its conversation will live in one Space.">
      <UAlert v-if="failed" color="error" :description="failed" class="mb-3" />
      <UFormField v-if="candidates.length" label="Agent" help="An unused Agent you created can become personal." class="mx-auto mb-3 w-64 text-start">
        <USelect v-model="candidate" :items="candidateOptions" class="w-full" />
      </UFormField>
      <UFormField v-if="!candidate && accessible.length > 1" label="Space" class="mx-auto mb-3 w-64 text-start">
        <USelect v-model="choice" :items="options" placeholder="Choose a Space" class="w-full" />
      </UFormField>
      <UButton label="Open My agent" :disabled="!candidate && accessible.length > 1 && !choice" @click="open" />
    </LayoutEmptyState>
    <LayoutEmptyState v-else-if="!accessible.length" icon="i-ph-buildings" title="Join a Space to open My agent" />
  </div>
</template>
