<script setup lang="ts">
import { useElementSize, useIntervalFn, watchDebounced } from '@vueuse/core'
import { fitBrowserViewport, type BrowserProfileId } from '~~/shared/browser'

const props = defineProps<{
  profileId?: BrowserProfileId
  viewId?: string
  viewer?: string
  error?: string
  busy?: boolean
  visible?: boolean
}>()
const { api } = useApi()
const pane = useTemplateRef('pane')
const { width, height } = useElementSize(pane)
let resizing: Promise<unknown> | undefined

function measure() {
  return pane.value ? fitBrowserViewport(pane.value.clientWidth, pane.value.clientHeight) : undefined
}

async function resize() {
  const viewport = measure()
  const profileId = props.profileId
  const viewId = props.viewId
  if (!viewport || !profileId || !viewId || !props.viewer || props.visible === false || document.hidden || resizing || props.busy) return
  resizing = api('/api/browser/session', {
    method: 'POST',
    body: { action: 'resize', profileId, viewId, viewport },
  })
  try {
    await resizing
  } catch {
    // The viewer stays connected. The next sync retries a temporary failure.
  } finally {
    resizing = undefined
    const next = measure()
    if (next && (next.width !== viewport.width || next.height !== viewport.height || props.profileId !== profileId)) void resize()
  }
}

watchDebounced([width, height, () => props.viewer, () => props.busy], resize, { debounce: 300 })
useIntervalFn(resize, 20_000)
defineExpose({ measure, settle: () => resizing?.catch(() => {}) })
</script>

<template>
  <div ref="pane" class="flex min-h-0 min-w-0 flex-1 flex-col">
    <UAlert v-if="error" class="m-3" color="error" :description="error" />
    <iframe
      v-if="viewer" :key="profileId" :src="viewer" title="Cloud browser" class="min-h-0 w-full flex-1 border-0"
      sandbox="allow-scripts allow-same-origin" referrerpolicy="no-referrer"
    />
    <slot v-else-if="!error" />
  </div>
</template>
