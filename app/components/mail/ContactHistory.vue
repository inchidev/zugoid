<script setup lang="ts">
import { useInfiniteQuery } from '@tanstack/vue-query'
import { useEventListener, useResizeObserver } from '@vueuse/core'
import type { MailHistoryPageDTO, MemberDTO } from '~~/shared/types'
import { formatDateTime } from '~~/shared/format'

const props = defineProps<{ threadId: string; mailboxId: string; members: MemberDTO[] }>()
const emit = defineEmits<{ openTopic: [id: string]; read: [threadId: string, messageId: string, generation: number] }>()
const { api } = useApi()
const session = useSessionStore()
const names = computed(() => Object.fromEntries(props.members.map(m => [m.user.id, m.nickname || m.user.displayName])))
const history = useInfiniteQuery({
  queryKey: computed(() => ['mail-history', props.mailboxId, props.threadId]),
  queryFn: ({ pageParam }) => api<MailHistoryPageDTO>(`/api/mail/threads/${props.threadId}/history`, { query: { before: pageParam || undefined } }),
  initialPageParam: '',
  getNextPageParam: page => page.nextCursor ?? undefined,
  refetchInterval: 60_000,
})
const messages = computed(() => [...(history.data.value?.pages ?? [])].reverse().flatMap(page => page.messages))
const scroller = useTemplateRef('scroller')
const timeline = useTemplateRef('timeline')
const rows = useTemplateRef('rows')
const seen = new Map<string, string>()
let pinned = true
function unpin() {
  pinned = false
}

// A short preview may grow into a tall HTML email. Keep its start in view
// until the reader scrolls back, and never mark offscreen topics as read.
function alignLatest() {
  const el = scroller.value
  const latest = timeline.value?.lastElementChild
  if (el && latest && pinned) el.scrollTop += latest.getBoundingClientRect().top - el.getBoundingClientRect().top
  scheduleRead()
}

function readVisible() {
  const el = scroller.value
  if (!el || document.hidden || !document.hasFocus()) return
  const viewport = el.getBoundingClientRect()
  const visible = new Set((rows.value ?? []).filter(row => {
    const box = row.getBoundingClientRect()
    const height = Math.min(viewport.bottom, box.bottom) - Math.max(viewport.top, box.top)
    return height >= Math.min(box.height, viewport.height) / 2 && height > 0
  }).map(row => row.dataset.id))
  for (const message of [...messages.value].reverse()) {
    if (!message.unread || !visible.has(message.id)) continue
    if ((seen.get(message.channelId) ?? '') >= message.id) continue
    seen.set(message.channelId, message.id)
    emit('read', message.channelId, message.id, message.readGeneration)
  }
}
let timer: ReturnType<typeof setTimeout>
function scheduleRead() {
  clearTimeout(timer)
  timer = setTimeout(readVisible, 350)
}
onBeforeUnmount(() => clearTimeout(timer))
useResizeObserver(timeline, alignLatest)
watch(() => messages.value.at(-1)?.id, (id, previous) => {
  if (id && previous && messages.value.at(-1)?.author.id === session.user?.id) pinned = true
})
watch(messages, alignLatest, { flush: 'post' })
if (import.meta.client) {
  useEventListener(window, 'focus', scheduleRead)
  useEventListener(document, 'visibilitychange', scheduleRead)
}

async function loadOlder() {
  const el = scroller.value
  if (!el) return
  pinned = false
  const height = el.scrollHeight
  await history.fetchNextPage()
  await nextTick()
  el.scrollTop += el.scrollHeight - height
}
</script>

<template>
  <div
    ref="scroller"
    class="min-h-0 flex-1 overflow-y-auto"
    @wheel="unpin"
    @touchstart.passive="unpin"
    @pointerdown="unpin"
    @keydown="unpin"
    @scroll="scheduleRead"
  >
    <LayoutSkeleton v-if="history.isPending.value" variant="messages" :rows="3" class="p-4" />
    <UButton v-else-if="history.isError.value" label="Retry loading conversation" color="neutral" variant="ghost" block @click="history.refetch()" />
    <UButton v-if="history.hasNextPage.value" label="Load older messages" color="neutral" variant="ghost" block :loading="history.isFetchingNextPage.value" @click="loadOlder" />
    <div ref="timeline">
      <article v-for="m in messages" :key="m.id" ref="rows" :data-id="m.id" class="pb-4">
        <div class="flex items-center gap-3 px-4 py-2">
          <button type="button" class="flex min-w-0 items-center gap-1.5 text-sm font-medium text-primary hover:underline" :title="`Open conversation · ${m.subject}`" @click="emit('openTopic', m.channelId)">
            <span class="truncate">{{ m.subject || '(no subject)' }}</span>
            <UIcon name="i-ph-arrow-up-right" class="size-3.5 shrink-0" />
          </button>
          <div class="flex-1 border-t border-default" />
          <span class="shrink-0 text-xs text-muted">{{ formatDateTime(m.createdAt) }}</span>
        </div>
        <ChatMessageItem :message="m" :names="names" :mine="m.author.id === session.user?.id" context-only read-only />
      </article>
    </div>
  </div>
</template>
