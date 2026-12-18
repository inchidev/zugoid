<script setup lang="ts">
import { useQuery } from '@tanstack/vue-query'
import { useIntersectionObserver } from '@vueuse/core'

const props = defineProps<{ hasOriginal?: boolean; threadId: string; messageId: string; content: string }>()
const { api } = useApi()
const { serverId } = useServer()
const session = useSessionStore()
const container = useTemplateRef('container')
const frame = useTemplateRef('frame')
const visible = ref(false)
const plain = ref(false)
useIntersectionObserver(container, ([entry]) => {
  if (entry?.isIntersecting) visible.value = true
}, { rootMargin: '200px' })

// Keep original MIME and private storage keys off the Client. A missing file,
// plain message or failed request leaves the ordinary text/quote view in place.
const body = useQuery({
  queryKey: computed(() => ['mail-html', serverId.value, session.user?.id, props.threadId, props.messageId]),
  queryFn: ({ signal }) => api<{ html: string | null }>(`/api/mail/threads/${props.threadId}/messages/${props.messageId}/html`, { signal }),
  enabled: computed(() => Boolean(props.hasOriginal && visible.value && session.user)),
  retry: false,
  gcTime: 0,
  staleTime: Infinity,
})
const html = computed(() => body.data.value?.html)
const omitted = computed(() => props.content.match(/\n\n(\[Zugoid did not keep [\s\S]*\])$/u)?.[1])

// Same-origin lets the parent measure the document and read a selection.
// Scripts are disabled both by the sandbox and by the document's own CSP.
const srcdoc = computed(() => `<!doctype html><html><head>
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'">
<meta name="referrer" content="no-referrer">
<style>
  body { margin:0; padding:12px; background:white; color:#202124; font:15px/1.5 system-ui,sans-serif; overflow-wrap:anywhere; display:flow-root }
  table, div, img { max-width:100% !important; box-sizing:border-box }
  img { height:auto }
  pre { white-space:pre-wrap }
  a { color:#1559bd }
  @media (max-width: 480px) {
    body { padding:6px }
    div[style*="padding"], td[style*="padding"] { padding-inline:8px !important }
    ul, ol { padding-inline-start:22px }
    td { min-width:0 !important; white-space:normal !important }
  }
  summary { cursor:pointer; color:#555; font-size:13px }
  blockquote { margin-inline:8px; border-inline-start:2px solid #ddd; padding-inline-start:12px }
</style></head><body>${html.value}</body></html>`)

let resize: ResizeObserver | undefined
function loaded() {
  const element = frame.value
  const doc = element?.contentDocument
  if (!element || !doc?.body) return
  // A linked remote image may have no alternative text. Keep its destination usable.
  for (const link of doc.links) {
    if (!link.textContent?.trim() && !link.querySelector('img')) link.textContent = link.hostname || 'Open link'
  }
  // Fold only a trailing quote, never an inline reply or the entire email.
  const quote = doc.querySelector<HTMLElement>('blockquote:last-of-type')
  if (quote && doc.body.innerText.trim() !== quote.innerText.trim()) {
    const tail = doc.createRange()
    tail.selectNodeContents(doc.body)
    tail.setStartAfter(quote)
    if (!tail.toString().trim() && !tail.cloneContents().querySelector('img, a')) {
      const details = doc.createElement('details')
      const summary = doc.createElement('summary')
      summary.textContent = 'Quoted text'
      quote.replaceWith(details)
      details.appendChild(summary)
      details.appendChild(quote)
    }
  }
  doc.addEventListener('selectionchange', () => {
    element.dispatchEvent(new CustomEvent('mail-selection', { bubbles: true, detail: doc.getSelection()?.toString().trim() }))
  })
  resize?.disconnect()
  resize = new ResizeObserver(() => {
    const height = Math.ceil(doc.body.getBoundingClientRect().height)
    element.style.height = `${Math.min(height, 24000)}px`
  })
  resize.observe(doc.body)
}
watch(frame, () => resize?.disconnect())
onBeforeUnmount(() => resize?.disconnect())
</script>

<template>
  <div ref="container" class="min-h-px">
    <button v-if="html" type="button" class="mb-1 text-xs text-muted hover:text-default hover:underline" @click="plain = !plain">
      {{ plain ? 'Show formatted email' : 'Show plain text' }}
    </button>
    <template v-if="html && !plain">
      <iframe
        ref="frame"
        title="Formatted email"
        class="block w-full max-w-3xl rounded-lg border-0 bg-white max-sm:-ms-14 max-sm:w-[calc(100%+5.5rem)]"
        sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
        referrerpolicy="no-referrer"
        :srcdoc="srcdoc"
        @load="loaded"
      />
      <p v-if="omitted" class="mt-1 text-sm text-muted">{{ omitted }}</p>
    </template>
    <slot v-else />
  </div>
</template>
