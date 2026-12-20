<script setup lang="ts">
import { MCP_SCOPE_LABELS, type McpConsentDTO, type McpScope } from '~~/shared/mcp'

definePageMeta({ layout: 'auth', middleware: ['auth'], browserTitle: 'Connect an MCP client' })
useHead({ meta: [{ name: 'referrer', content: 'no-referrer' }] })

const route = useRoute()
const session = useSessionStore()
const { api } = useApi()
const consent = shallowRef<McpConsentDTO | null>(null)
const error = ref('')
const subjectId = ref('')
const scopes = ref<McpScope[]>([])
const busy = ref(false)
const loading = ref(true)
const oauthQuery = computed(() => route.fullPath.split('?').slice(1).join('?').split('#')[0] || '')
const subject = computed(() => consent.value?.subjects.find(item => item.id === subjectId.value))
const allowedScopes = computed(() => consent.value?.scopes.filter(scope => subject.value?.scopes.includes(scope)) || [])
const subjectOptions = computed(() => consent.value?.subjects.map(item => ({
  value: item.id,
  label: item.kind === 'agent' ? `${item.displayName} · Agent` : `${item.displayName} · You`,
})) || [])

watch(allowedScopes, value => { scopes.value = value.filter(scope => !scope.startsWith('factory:')) })

onMounted(async () => {
  try {
    consent.value = await api<McpConsentDTO>('/api/mcp/consent', { query: { oauth_query: oauthQuery.value } })
    subjectId.value = consent.value.subjects.find(item => item.kind === 'human')?.id || ''
  }
  catch (cause) { error.value = errorMessage(cause) }
  finally { loading.value = false }
})

async function decide(accept: boolean) {
  busy.value = true
  error.value = ''
  try {
    const result = await api<{ url: string }>('/api/mcp/consent', {
      method: 'POST', body: { oauth_query: oauthQuery.value, accept, subjectId: subjectId.value, scopes: scopes.value },
    })
    // This callback has been validated by the OAuth provider, including native-client URLs.
    window.location.assign(result.url)
  }
  catch (cause) { error.value = errorMessage(cause); busy.value = false }
}
</script>

<template>
  <div class="space-y-6">
    <div>
      <UIcon name="i-ph-plugs-connected" class="mb-4 size-8 text-muted" />
      <h1 class="text-2xl font-semibold text-highlighted">Connect {{ consent?.clientName || 'an MCP client' }}</h1>
      <p class="mt-2 text-sm text-muted">Grant access to this Server as yourself or an Agent you manage.</p>
    </div>

    <UAlert v-if="error" color="error" variant="subtle" title="Connection could not be completed" :description="error" />
    <p v-if="loading" role="status" class="text-sm text-muted">Loading connection request…</p>
    <template v-else-if="consent">
      <div class="rounded-lg border border-default p-4 text-sm">
        <p class="font-medium text-highlighted">{{ consent.clientName }}</p>
        <p class="mt-1 text-muted">Client names are supplied by the application. Check the callback before allowing access.</p>
        <p class="mt-3 break-all font-mono text-xs text-muted">{{ consent.redirectUri }}</p>
      </div>

      <UFormField v-if="subjectOptions.length > 1" label="Act as" description="Actions and authorship belong to this Member. Their current Role still applies.">
        <USelect v-model="subjectId" :items="subjectOptions" class="w-full" :disabled="busy" />
      </UFormField>
      <div v-else-if="subject?.displayName || session.user?.displayName" class="space-y-1 text-sm">
        <p class="font-medium text-highlighted">{{ subject ? 'Act as' : 'Signed in as' }}</p>
        <p>{{ subject?.displayName || session.user?.displayName }}</p>
      </div>

      <UAlert
        v-if="!consent.subjects.length"
        color="warning"
        variant="subtle"
        title="Your Role needs Connect MCP clients"
        description="Ask the Server Owner to add this permission to your Role, then start the connection again."
      />
      <template v-else>
        <fieldset>
          <legend class="mb-3 text-sm font-medium text-highlighted">Allow this application to</legend>
          <UButton
            v-if="allowedScopes.includes('factory:read')" class="mb-3" variant="soft" size="sm" :disabled="busy"
            label="Select game tools only" @click="scopes = allowedScopes.filter(scope => scope.startsWith('factory:'))" />
          <div class="space-y-3">
            <UCheckbox
              v-for="scope in consent.scopes" :key="scope" :label="MCP_SCOPE_LABELS[scope]"
              :disabled="busy || !allowedScopes.includes(scope)" :model-value="scopes.includes(scope)"
              @update:model-value="checked => { scopes = checked === true ? [...new Set([...scopes, scope])] : scopes.filter(value => value !== scope) }" />
          </div>
        </fieldset>
        <p v-if="!allowedScopes.length" class="text-sm text-muted">This Member’s Role does not allow the requested actions.</p>
        <p v-if="consent.offlineAccess" class="text-sm text-muted">The application may renew access until this connection is revoked or expires.</p>
        <p class="text-sm text-muted">You can revoke access in My Settings → Connected apps on this Server.</p>
      </template>

      <div class="flex flex-wrap justify-end gap-3">
        <UButton label="Deny" color="neutral" variant="soft" :disabled="busy" @click="decide(false)" />
        <UButton v-if="consent.subjects.length" label="Allow access" :loading="busy" :disabled="!subject || !scopes.length" @click="decide(true)" />
      </div>
    </template>
  </div>
</template>
