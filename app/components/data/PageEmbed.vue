<script setup lang="ts">
import { NodeViewWrapper, nodeViewProps } from '@tiptap/vue-3'
import { pageEmbed, pageEmbedPath } from '~~/shared/page-embeds'

const props = defineProps(nodeViewProps)
const embed = computed(() => pageEmbed(props.node.attrs.kind, props.node.attrs.resourceId, props.node.attrs.viewId))
</script>

<template>
  <NodeViewWrapper v-if="embed" data-page-embed contenteditable="false" class="not-prose my-5 min-w-0 rounded-lg border border-default">
    <div class="flex items-center justify-end gap-1 px-2 py-1">
      <UButton :to="pageEmbedPath(embed)" :label="embed.kind === 'database' ? 'Open database' : 'Open app'" icon="i-ph-arrow-square-out" variant="ghost" color="neutral" size="xs" />
      <UButton v-if="editor.isEditable" aria-label="Remove embed" icon="i-ph-x" variant="ghost" color="neutral" size="xs" @click="deleteNode" />
    </div>
    <DataEmbeddedTable v-if="embed.kind === 'database'" :database-id="embed.resourceId" :view-id="embed.viewId" />
    <DataEmbeddedApp v-else :app-id="embed.resourceId" />
  </NodeViewWrapper>
  <NodeViewWrapper v-else contenteditable="false" class="text-muted">Invalid embed</NodeViewWrapper>
</template>
