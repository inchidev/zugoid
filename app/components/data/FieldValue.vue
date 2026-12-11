<script setup lang="ts">
/**
 * One field's value as it reads in a list, card or calendar: color-coded option chips,
 * media thumbnails, people with avatars, linked records, clickable addresses.
 */
import type { DatabaseValue } from '~~/shared/database'
import type { ItemAttachmentDTO } from '~~/shared/data-items'
import { databasePath } from '~~/shared/paths'
import type { DatabaseFieldDTO, LinkedRecordDTO, PublicUser } from '~~/shared/types'
import { optionBadgeClass, shortUrl } from '~/utils/database-fields'

const props = withDefaults(defineProps<{
  field: DatabaseFieldDTO
  value: DatabaseValue | undefined
  members?: Record<string, PublicUser>
  linked?: Record<string, LinkedRecordDTO>
  attachments?: Record<string, ItemAttachmentDTO>
  /** Show a dash for an empty value instead of nothing. */
  placeholder?: boolean
}>(), { members: () => ({}), linked: () => ({}), attachments: () => ({}), placeholder: false })

const { serverUrl } = useApi()
const list = computed(() => Array.isArray(props.value) ? props.value : [])
const empty = computed(() => props.value === null || props.value === undefined || props.value === '' || (Array.isArray(props.value) && !props.value.length))
const text = computed(() => typeof props.value === 'string' || typeof props.value === 'number' ? String(props.value) : '')
</script>

<template>
  <span v-if="empty" class="text-dimmed">{{ placeholder ? '—' : '' }}</span>
  <UIcon v-else-if="field.type === 'boolean'" :name="value ? 'i-ph-check-square' : 'i-ph-square'" class="size-4" :class="value ? 'text-highlighted' : 'text-dimmed'" :aria-label="value ? 'Yes' : 'No'" />
  <span
    v-else-if="field.type === 'select'"
    class="inline-flex max-w-full items-center truncate rounded-md border px-1.5 py-0.5 text-xs font-medium"
    :class="optionBadgeClass(field, text)"
  >{{ text }}</span>
  <span v-else-if="field.type === 'multi_select'" class="flex min-w-0 flex-wrap gap-1">
    <span
      v-for="option in list"
      :key="option"
      class="inline-flex max-w-full items-center truncate rounded-md border px-1.5 py-0.5 text-xs font-medium"
      :class="optionBadgeClass(field, option)"
    >{{ option }}</span>
  </span>
  <span v-else-if="field.type === 'media'" class="flex min-w-0 flex-wrap items-center gap-1">
    <template v-for="id in list" :key="id">
      <a
        v-if="attachments[id]"
        :href="serverUrl(attachments[id]!.url)"
        target="_blank"
        rel="noopener noreferrer"
        class="inline-flex max-w-full items-center gap-1 overflow-hidden rounded border border-default bg-elevated text-xs hover:ring-1 hover:ring-primary"
        :title="attachments[id]!.filename"
        @click.stop
      >
        <img
          v-if="attachments[id]!.contentType.startsWith('image/')"
          :src="serverUrl(attachments[id]!.thumbUrl ?? attachments[id]!.url)"
          :alt="attachments[id]!.filename"
          class="size-6 shrink-0 object-cover"
        >
        <span v-else class="flex items-center gap-1 px-1.5 py-0.5">
          <UIcon name="i-ph-file" class="size-3.5 shrink-0 text-muted" />
          <span class="max-w-28 truncate">{{ attachments[id]!.filename }}</span>
        </span>
      </a>
    </template>
  </span>
  <span v-else-if="field.type === 'person'" class="flex min-w-0 flex-wrap items-center gap-1.5">
    <span v-for="id in list" :key="id" class="flex min-w-0 items-center gap-1 text-sm">
      <UserAvatar v-if="members[id]" :user="members[id]!" size="2xs" />
      <span class="truncate">{{ members[id]?.displayName ?? 'Former member' }}</span>
    </span>
  </span>
  <span v-else-if="field.type === 'relation'" class="flex min-w-0 flex-wrap gap-1">
    <template v-for="id in list" :key="id">
      <NuxtLink
        v-if="linked[id]"
        :to="databasePath(linked[id]!.databaseId, false, null, id)"
        class="max-w-full truncate rounded-md bg-elevated px-1.5 py-0.5 text-xs text-highlighted underline decoration-dotted underline-offset-2 hover:bg-accented"
        @click.stop
      >{{ linked[id]!.title }}</NuxtLink>
      <span v-else class="max-w-full truncate rounded-md bg-elevated px-1.5 py-0.5 text-xs text-dimmed" title="A record of a database you cannot open">No access</span>
    </template>
  </span>
  <a v-else-if="field.type === 'url'" :href="text" target="_blank" rel="noopener noreferrer" class="block max-w-full truncate text-sm text-highlighted underline decoration-dotted underline-offset-2 hover:text-primary" @click.stop>{{ shortUrl(text) }}</a>
  <a v-else-if="field.type === 'email'" :href="`mailto:${text}`" class="block max-w-full truncate text-sm text-highlighted underline decoration-dotted underline-offset-2 hover:text-primary" @click.stop>{{ text }}</a>
  <a v-else-if="field.type === 'phone'" :href="`tel:${text}`" class="block max-w-full truncate text-sm text-highlighted underline decoration-dotted underline-offset-2 hover:text-primary" @click.stop>{{ text }}</a>
  <span v-else class="block max-w-full truncate text-sm">{{ text }}</span>
</template>
