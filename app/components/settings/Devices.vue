<script setup lang="ts">
import { useQuery, useQueryClient } from '@tanstack/vue-query'
import type { DeviceDTO } from '~~/shared/devices'

const { api } = useApi()
const toast = useToast()
const cache = useQueryClient()
const devices = useQuery({ queryKey: ['devices'], queryFn: () => api<{ devices: DeviceDTO[] }>('/api/devices'), refetchInterval: 5000 })
const busy = ref(false)
const nativeDevice = computed(() => window.__ZUGOID_NATIVE_DEVICE__)

function status(device: DeviceDTO) {
  if (!device.enabled) return 'Unpaired'
  return device.lastSeen && Date.now() - Date.parse(device.lastSeen) < 15000 ? 'Connected' : 'Offline'
}

async function pair() {
  if (!nativeDevice.value) return
  busy.value = true
  try {
    const { code } = await api<{ code: string; expiresAt: string }>('/api/devices/pairing', { method: 'POST', body: { name: 'My Mac' } })
    const paired = await nativeDevice.value.pair({ server: window.location.origin, code })
    toast.add({ title: `${paired.name} paired`, color: 'success' })
    await cache.invalidateQueries({ queryKey: ['devices'] })
  }
  catch (error) {
    toast.add({ title: errorMessage(error), color: 'error' })
  }
  finally {
    busy.value = false
  }
}

async function unpair(id: string) {
  busy.value = true
  try {
    await api(`/api/devices/${id}`, { method: 'DELETE' })
    await cache.invalidateQueries({ queryKey: ['devices'] })
  }
  catch (error) {
    toast.add({ title: errorMessage(error), color: 'error' })
  }
  finally {
    busy.value = false
  }
}
</script>

<template>
  <section class="space-y-3">
    <div class="flex flex-wrap items-center justify-between gap-3">
      <p class="max-w-2xl text-sm text-muted">Pair a Mac running Zugoid for Mac so an Agent with <strong>Use a computer</strong> can work on it through cua-driver. Actions stay inside the Run that started them and the computer’s last seen time shows whether it is online.</p>
      <UButton v-if="nativeDevice" label="Pair this Mac" icon="i-ph-desktop" :loading="busy" @click="pair" />
    </div>
    <p v-if="!nativeDevice" class="rounded border border-default p-3 text-sm text-muted">Open this Server in Zugoid for Mac to pair this Mac.</p>
    <LayoutLoadError v-if="devices.error.value" message="Devices did not load." :retry="devices.refetch" />
    <p v-if="!devices.isPending.value && !(devices.data.value?.devices.length)" class="text-sm text-muted">No computer is paired yet.</p>
    <ul v-if="devices.data.value?.devices.length" class="divide-y divide-default rounded border border-default">
      <li v-for="device in devices.data.value.devices" :key="device.id" class="flex flex-wrap items-center gap-3 p-3">
        <span class="flex size-8 shrink-0 items-center justify-center rounded-md bg-elevated text-muted"><UIcon name="i-ph-desktop" class="size-4" /></span>
        <span class="min-w-0 flex-1">
          <span class="block text-sm font-medium text-highlighted">{{ device.name }}</span>
          <span class="block text-xs text-muted">{{ status(device) }} · {{ device.platform }} · {{ device.lastSeen ? `last seen ${new Date(device.lastSeen).toLocaleString()}` : 'never connected' }}</span>
        </span>
        <UButton v-if="device.enabled" label="Unpair" color="neutral" variant="outline" size="xs" :loading="busy" @click="unpair(device.id)" />
      </li>
    </ul>
  </section>
</template>
