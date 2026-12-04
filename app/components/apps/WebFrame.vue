<script setup lang="ts">
const props = defineProps<{ endpoint: string; title: string }>()
const { api } = useApi()
const frame = useTemplateRef<HTMLIFrameElement>('frame')
let port: MessagePort | undefined
let running = false

function connect() {
  if (port || !frame.value?.contentWindow) return
  const channel = new MessageChannel()
  const sender = channel.port1
  port = sender
  sender.onmessage = async ({ data }: MessageEvent<unknown>) => {
    if (!data || typeof data !== 'object' || !('id' in data) || typeof data.id !== 'string' || data.id.length > 64 || !('input' in data)) return
    const { id, input } = data
    if (running) {
      sender.postMessage({ id, error: 'Wait for the current request to complete.' })
      return
    }
    running = true
    try {
      const { result } = await api<{ result: unknown }>(props.endpoint, { method: 'POST', body: JSON.stringify(input ?? null), headers: { 'Content-Type': 'application/json' } })
      sender.postMessage({ id, result })
    } catch (error) {
      sender.postMessage({ id, error: errorMessage(error) })
    } finally {
      running = false
    }
  }
  frame.value.contentWindow.postMessage({ type: 'zugoid-app-connect' }, '*', [channel.port2])
}

onBeforeUnmount(() => port?.close())
</script>

<template>
  <iframe
    ref="frame"
    :src="endpoint"
    :title="title"
    sandbox="allow-scripts"
    referrerpolicy="no-referrer"
    class="h-full min-h-[32rem] w-full border-0"
    @load="connect"
  />
</template>
