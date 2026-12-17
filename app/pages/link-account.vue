<script setup lang="ts">
definePageMeta({ layout: 'auth', middleware: 'auth' })

const route = useRoute()
const session = useSessionStore()
const { api } = useApi()
const challenge = computed(() => typeof route.query.challenge === 'string' ? route.query.challenge : '')
const site = computed(() => route.query.site === 'https://zugoid.com' || route.query.site === 'https://zugoid.ru' ? route.query.site : '')
const siteName = computed(() => site.value && new URL(site.value).hostname)
const busy = ref(false)
const error = ref('')

async function confirm() {
  busy.value = true
  error.value = ''
  try {
    const result = await api<{ url: string }>('/api/setup/cloud-account-link', {
      method: 'POST',
      body: { challenge: challenge.value, site: site.value },
    })
    await navigateTo(result.url, { external: true })
  }
  catch (cause) {
    error.value = errorMessage(cause)
  }
  finally {
    busy.value = false
  }
}
</script>

<template>
  <div class="space-y-5">
    <h1 class="text-2xl font-semibold">Link {{ session.health?.appName || 'this Server' }}</h1>
    <template v-if="site && challenge">
      <p class="text-sm text-muted">
        Add this Server to the account you used on {{ siteName }} for subscriptions and releases.
        Your local Account, messages and files stay on this Server.
      </p>
      <UAlert v-if="error" color="error" :description="error" />
      <div class="flex gap-2">
        <UButton :loading="busy" label="Confirm as Owner" @click="confirm" />
        <UButton to="/" color="neutral" variant="outline" label="Cancel" />
      </div>
    </template>
    <UAlert v-else color="warning" description="Open the link again from the VPS setup page on the Zugoid site." />
  </div>
</template>
