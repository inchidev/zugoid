<script setup lang="ts">
import { useQueryClient } from '@tanstack/vue-query'
import type { ClientMsg, MemberDTO } from '~~/shared/types'

/**
 * A task's conversation. It is an ordinary channel kept out of the navigation,
 * so it reuses the chat message list, composer, reactions, files, and realtime.
 * The channel is created the first time someone opens the task.
 */
const props = withDefaults(defineProps<{
  taskId: string
  channelId: string | null
  serverId: string
  members: MemberDTO[]
  canCreate: boolean
  fullHeight?: boolean
  hideTitle?: boolean
}>(), { fullHeight: false, hideTitle: false })

const { api } = useApi()
const qc = useQueryClient()
const ui = useUiStore()

const channelId = ref<string | null>(props.channelId)
const failed = ref(false)

async function ensureChannel() {
  if (channelId.value || !props.canCreate) return
  failed.value = false
  try {
    const res = await api<{ channelId: string }>(`/api/tasks/${props.taskId}/discussion`, { method: 'POST' })
    channelId.value = res.channelId
    void qc.invalidateQueries({ queryKey: ['task'] })
  }
  catch {
    failed.value = true
  }
}

watch(() => [props.taskId, props.channelId, props.canCreate] as const, ([, id]) => {
  channelId.value = id
  void ensureChannel()
}, { immediate: true })

const { send, retry } = useChannelSocket(computed(() => channelId.value || ''))

function onReply(id: string) {
  if (channelId.value) ui.startReply(channelId.value, id)
}
</script>

<template>
  <section :class="fullHeight ? 'flex h-full min-h-0 flex-1 flex-col' : ''">
    <div v-if="!hideTitle && !fullHeight" class="mb-2 text-sm font-medium">Discussion</div>
    <LayoutLoadError v-if="failed" inline message="The discussion did not load." :retry="ensureChannel" />
    <p v-else-if="!channelId && !canCreate" class="text-sm text-muted" :class="fullHeight ? 'p-4' : ''">No discussion yet. A task editor can start one.</p>
    <div v-else class="flex flex-col overflow-hidden" :class="fullHeight ? 'min-h-0 flex-1' : 'h-[26rem] rounded-lg border border-default'">
      <LayoutSkeleton v-if="!channelId" variant="messages" :rows="3" class="flex-1" />
      <template v-else>
        <ChatMessageList
          :channel-id="channelId"
          :members="members"
          channel-name="this task"
          :show-intro="false"
          :allow-threads="false"
          @reply="onReply"
          @read="(messageId) => send({ t: 'read', messageId } as ClientMsg)"
          @retry="retry"
        />
        <ChatComposer
          :channel-id="channelId"
          :server-id="serverId"
          :members="members"
          :send="send as (msg: ClientMsg) => void"
          placeholder="Write about this task"
        />
      </template>
    </div>
  </section>
</template>
