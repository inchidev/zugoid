<script setup lang="ts">
/**
 * Notion-grade cell & property editor:
 * - Color-coded Select & Multi-select with inline option creation, per-option color picker, and pill × removal
 * - Date popover with quick presets (Today, Tomorrow, +7d, Clear) + readable formatting
 * - URL / Email / Phone with hover quick-open button alongside inline editing
 * - Files & Media thumbnails + MediaPicker
 * - Person avatars + Relation searchable chips
 */
import { DatabaseOptionColors, type DatabaseOptionColor, type DatabaseValue } from '~~/shared/database'
import type { ItemAttachmentDTO } from '~~/shared/data-items'
import type { DatabaseFieldDTO, LinkedRecordDTO, MemberDTO } from '~~/shared/types'
import { fieldInputType, OPTION_COLOR_DOTS, optionBadgeClass, optionColorFor } from '~/utils/database-fields'

const props = withDefaults(defineProps<{
  field: DatabaseFieldDTO
  value: DatabaseValue | undefined
  itemId?: string | null
  ensureItemId?: () => Promise<string | null>
  members?: MemberDTO[]
  linked?: Record<string, LinkedRecordDTO>
  attachments?: Record<string, ItemAttachmentDTO>
  disabled?: boolean
  canManageFields?: boolean
  /** Borderless and 36px tall, for a table cell. */
  cell?: boolean
}>(), { itemId: null, ensureItemId: undefined, members: () => [], linked: () => ({}), attachments: () => ({}), disabled: false, canManageFields: false, cell: false })

const emit = defineEmits<{
  update: [value: DatabaseValue]
  linked: [records: LinkedRecordDTO[]]
  attached: [attachment: ItemAttachmentDTO]
  createOption: [payload: { field: DatabaseFieldDTO; option: string }]
  updateOptionColor: [payload: { field: DatabaseFieldDTO; option: string; color: DatabaseOptionColor }]
}>()

const list = computed(() => Array.isArray(props.value) ? props.value : [])
const text = computed(() => typeof props.value === 'string' || typeof props.value === 'number' ? String(props.value) : '')
const { serverUrl } = useApi()

function avatarOf(user: MemberDTO['user']) {
  const src = userAvatarSrc(user)
  return { src: src?.startsWith('/api/') ? serverUrl(src) : src ?? undefined, alt: user.displayName, text: (user.displayName || '?').slice(0, 1).toUpperCase() }
}

const memberOptions = computed(() => props.members.map(member => ({ label: member.user.displayName, value: member.user.id, avatar: avatarOf(member.user) })))
const variant = computed(() => props.cell ? 'none' : 'outline')
const cellUi = computed(() => props.cell ? { base: 'h-9 px-3' } : undefined)

// --- Select / Multi-select popover ---
const selectOpen = ref(false)
const optionSearch = ref('')
const colorPickerFor = ref<string | null>(null)
watch(selectOpen, (open) => {
  if (!open) { optionSearch.value = ''; colorPickerFor.value = null }
})

const filteredOptions = computed(() => {
  const q = optionSearch.value.trim().toLowerCase()
  return q ? props.field.options.filter(opt => opt.toLowerCase().includes(q)) : props.field.options
})
const canCreateOption = computed(() => {
  const candidate = optionSearch.value.trim()
  if (!candidate || !props.canManageFields) return false
  return !props.field.options.some(opt => opt.toLowerCase() === candidate.toLowerCase())
})

function pickOption(option: string) {
  if (props.field.type === 'select') {
    emit('update', text.value === option ? null : option)
    selectOpen.value = false
  }
  else {
    const next = list.value.includes(option) ? list.value.filter(item => item !== option) : [...list.value, option]
    emit('update', next)
  }
}

function removeMultiOption(option: string) {
  if (props.disabled) return
  emit('update', list.value.filter(item => item !== option))
}

function submitNewOption() {
  const option = optionSearch.value.trim()
  if (!option || !canCreateOption.value) return
  emit('createOption', { field: props.field, option })
  optionSearch.value = ''
  if (props.field.type === 'select') selectOpen.value = false
}

// --- Date popover ---
const dateOpen = ref(false)
function isoOffsetDays(days: number): string {
  const d = new Date()
  d.setDate(d.getDate() + days)
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}
const formattedDate = computed(() => {
  if (!text.value) return ''
  if (text.value === isoOffsetDays(0)) return 'Today'
  if (text.value === isoOffsetDays(1)) return 'Tomorrow'
  if (text.value === isoOffsetDays(-1)) return 'Yesterday'
  const parsed = new Date(`${text.value}T00:00:00`)
  if (Number.isNaN(parsed.getTime())) return text.value
  return parsed.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: parsed.getFullYear() === new Date().getFullYear() ? undefined : 'numeric' })
})
function pickDate(value: string | null) {
  emit('update', value || null)
  dateOpen.value = false
}

// --- URL / Email / Phone quick-action href ---
const quickActionHref = computed(() => {
  const raw = text.value.trim()
  if (!raw) return null
  if (props.field.type === 'url') return /^[a-z][a-z0-9+.-]*:\/\//iu.test(raw) ? raw : `https://${raw}`
  if (props.field.type === 'email') return `mailto:${raw}`
  if (props.field.type === 'phone') return `tel:${raw}`
  return null
})
const quickActionIcon = computed(() =>
  props.field.type === 'email' ? 'i-ph-envelope-simple' : props.field.type === 'phone' ? 'i-ph-phone' : 'i-ph-arrow-square-out',
)

// --- Media picker ---
const mediaOpen = ref(false)
const ensuredItemId = ref<string | null>(null)
const mediaBusy = ref(false)
const effectiveItemId = computed(() => props.itemId ?? ensuredItemId.value)
watch(() => props.itemId, (next) => { if (next) ensuredItemId.value = null })

async function openMediaPicker() {
  if (props.disabled || mediaBusy.value) return
  if (effectiveItemId.value) {
    mediaOpen.value = true
    return
  }
  if (!props.ensureItemId) return
  mediaBusy.value = true
  try {
    const id = await props.ensureItemId()
    if (id) {
      ensuredItemId.value = id
      mediaOpen.value = true
    }
  }
  finally {
    mediaBusy.value = false
  }
}

function onAttachMedia(attachment: ItemAttachmentDTO) {
  emit('attached', attachment)
  if (!list.value.includes(attachment.id)) emit('update', [...list.value, attachment.id])
}
function removeMedia(id: string) {
  emit('update', list.value.filter(entry => entry !== id))
}

function commitInput(event: Event) {
  const raw = (event.target as HTMLInputElement).value
  const next: DatabaseValue = props.field.type === 'number' ? (raw === '' ? null : Number(raw)) : (raw || null)
  if (props.value === next) return
  emit('update', next)
}

function onInputKeydown(event: KeyboardEvent) {
  if (event.key !== 'Enter' || event.isComposing) return
  const input = event.target as HTMLInputElement
  input.blur()
  // Move focus down to the same column in the next table row, like Notion / Sheets.
  const td = input.closest('td')
  const tr = td?.closest('tr')
  if (!td || !tr) return
  const colIndex = Array.from(tr.children).indexOf(td)
  const nextRow = tr.nextElementSibling
  const nextCell = nextRow?.children[colIndex]
  const nextFocusable = nextCell?.querySelector<HTMLElement>('input, button')
  if (nextFocusable) {
    event.preventDefault()
    nextFocusable.focus()
  }
}

function commitList(value: unknown) {
  emit('update', Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : [])
}
</script>

<template>
  <UCheckbox v-if="field.type === 'boolean'" :model-value="Boolean(value)" :disabled="disabled" :aria-label="field.name" :class="cell ? 'px-3' : ''" @update:model-value="emit('update', Boolean($event))" />

  <!-- Color-coded Select & Multi-select with inline option creation, pill × removal, and color swatches -->
  <UPopover v-else-if="field.type === 'select' || field.type === 'multi_select'" v-model:open="selectOpen" :content="{ align: 'start' }">
    <button
      type="button"
      class="flex min-h-9 w-full min-w-0 flex-wrap items-center gap-1 text-start focus-visible:outline-2 focus-visible:outline-primary disabled:cursor-not-allowed"
      :class="cell ? 'px-2.5 py-1.5' : 'rounded-md px-2.5 py-1.5 ring ring-inset ring-accented hover:bg-elevated/60'"
      :disabled="disabled"
      :aria-label="field.name"
    >
      <template v-if="field.type === 'select' && text">
        <span class="inline-flex max-w-full items-center truncate rounded-md border px-1.5 py-0.5 text-xs font-medium" :class="optionBadgeClass(field, text)">{{ text }}</span>
      </template>
      <template v-else-if="field.type === 'multi_select' && list.length">
        <span
          v-for="option in list"
          :key="option"
          class="group/pill inline-flex max-w-full items-center gap-0.5 truncate rounded-md border px-1.5 py-0.5 text-xs font-medium"
          :class="optionBadgeClass(field, option)"
        >
          <span class="truncate">{{ option }}</span>
          <span
            v-if="!disabled"
            role="button"
            tabindex="-1"
            class="ms-0.5 opacity-60 hover:opacity-100"
            :aria-label="`Remove ${option}`"
            @click.stop="removeMultiOption(option)"
          >
            <UIcon name="i-ph-x" class="size-2.5" />
          </span>
        </span>
      </template>
      <span v-else class="text-sm text-dimmed">{{ disabled ? '' : ' ' }}</span>
    </button>
    <template #content>
      <div class="w-64 space-y-1.5 p-2">
        <UInput
          v-model="optionSearch"
          size="xs"
          :placeholder="canManageFields ? 'Search or create option…' : 'Search options…'"
          autofocus
          class="w-full"
          @keydown.enter.prevent="canCreateOption ? submitNewOption() : filteredOptions[0] && pickOption(filteredOptions[0])"
        />
        <ul class="max-h-60 space-y-0.5 overflow-y-auto">
          <li v-if="field.type === 'select' && text">
            <button type="button" class="flex w-full items-center gap-2 rounded px-2 py-1 text-xs text-muted hover:bg-elevated" @click="emit('update', null); selectOpen = false">
              <UIcon name="i-ph-x" class="size-3.5" />Clear value
            </button>
          </li>
          <li v-for="option in filteredOptions" :key="option" class="space-y-1">
            <div class="group/opt flex items-center gap-1 rounded px-1.5 py-1 hover:bg-elevated">
              <button
                type="button"
                class="flex min-w-0 flex-1 items-center gap-2 text-start"
                @click="pickOption(option)"
              >
                <span class="inline-flex max-w-full truncate rounded-md border px-1.5 py-0.5 text-xs font-medium" :class="optionBadgeClass(field, option)">{{ option }}</span>
                <UIcon
                  v-if="(field.type === 'select' && text === option) || (field.type === 'multi_select' && list.includes(option))"
                  name="i-ph-check"
                  class="ms-auto size-3.5 shrink-0 text-primary"
                />
              </button>
              <button
                v-if="canManageFields"
                type="button"
                class="rounded p-0.5 text-dimmed opacity-0 transition-opacity hover:bg-accented hover:text-default group-hover/opt:opacity-100"
                :class="colorPickerFor === option ? 'opacity-100 text-primary' : ''"
                :aria-label="`Color for ${option}`"
                @click.stop="colorPickerFor = colorPickerFor === option ? null : option"
              >
                <UIcon name="i-ph-palette" class="size-3.5" />
              </button>
            </div>
            <div v-if="colorPickerFor === option && canManageFields" class="flex flex-wrap items-center gap-1.5 rounded-md bg-muted/60 px-2 py-1.5">
              <button
                v-for="color in DatabaseOptionColors"
                :key="color"
                type="button"
                class="size-4 rounded-full border transition-transform hover:scale-125"
                :class="[OPTION_COLOR_DOTS[color], optionColorFor(field, option) === color ? 'ring-2 ring-highlighted ring-offset-1' : 'border-transparent']"
                :aria-label="`Set ${option} to ${color}`"
                @click.stop="emit('updateOptionColor', { field, option, color }); colorPickerFor = null"
              />
            </div>
          </li>
        </ul>
        <button
          v-if="canCreateOption"
          type="button"
          class="flex w-full items-center gap-1.5 rounded border border-dashed border-default px-2 py-1.5 text-xs font-medium text-primary hover:bg-elevated"
          @click="submitNewOption"
        >
          <UIcon name="i-ph-plus" class="size-3.5 shrink-0" />
          <span class="truncate">Create "{{ optionSearch.trim() }}"</span>
        </button>
        <p v-if="!filteredOptions.length && !canCreateOption" class="px-2 py-1.5 text-xs text-muted">No options</p>
      </div>
    </template>
  </UPopover>

  <!-- Notion-style Date Popover with quick presets -->
  <UPopover v-else-if="field.type === 'date'" v-model:open="dateOpen" :content="{ align: 'start' }">
    <button
      type="button"
      class="flex min-h-9 w-full min-w-0 items-center gap-1.5 text-start text-sm focus-visible:outline-2 focus-visible:outline-primary disabled:cursor-not-allowed"
      :class="cell ? 'px-3 py-1.5' : 'rounded-md px-2.5 py-1.5 ring ring-inset ring-accented hover:bg-elevated/60'"
      :disabled="disabled"
      :aria-label="field.name"
    >
      <span v-if="formattedDate" class="truncate text-default">{{ formattedDate }}</span>
      <span v-else class="text-dimmed">{{ disabled ? '' : ' ' }}</span>
    </button>
    <template #content>
      <div class="w-60 space-y-2 p-2.5">
        <div class="grid grid-cols-2 gap-1">
          <UButton size="xs" color="neutral" variant="soft" label="Today" @click="pickDate(isoOffsetDays(0))" />
          <UButton size="xs" color="neutral" variant="soft" label="Tomorrow" @click="pickDate(isoOffsetDays(1))" />
          <UButton size="xs" color="neutral" variant="soft" label="+7 days" @click="pickDate(isoOffsetDays(7))" />
          <UButton size="xs" color="neutral" variant="ghost" label="Clear" :disabled="!text" @click="pickDate(null)" />
        </div>
        <UInput
          :model-value="text"
          type="date"
          size="sm"
          class="w-full"
          @change="pickDate(($event.target as HTMLInputElement).value || null)"
        />
      </div>
    </template>
  </UPopover>

  <!-- Files & Media Field -->
  <div v-else-if="field.type === 'media'" class="flex min-h-9 w-full min-w-0 flex-wrap items-center gap-1.5" :class="cell ? 'px-2.5 py-1' : 'rounded-md px-2 py-1 ring ring-inset ring-accented'">
    <div
      v-for="id in list"
      :key="id"
      class="group/att relative inline-flex max-w-full items-center gap-1 overflow-hidden rounded border border-default bg-elevated text-xs"
    >
      <a
        v-if="attachments[id]"
        :href="serverUrl(attachments[id]!.url)"
        target="_blank"
        rel="noopener noreferrer"
        class="flex items-center gap-1"
        @click.stop
      >
        <img
          v-if="attachments[id]!.contentType.startsWith('image/')"
          :src="serverUrl(attachments[id]!.thumbUrl ?? attachments[id]!.url)"
          :alt="attachments[id]!.filename"
          class="size-7 shrink-0 object-cover"
        >
        <span v-else class="flex items-center gap-1 px-1.5 py-1">
          <UIcon name="i-ph-file" class="size-3.5 shrink-0 text-muted" />
          <span class="max-w-28 truncate">{{ attachments[id]!.filename }}</span>
        </span>
      </a>
      <span v-else class="px-1.5 py-1 text-dimmed">File</span>
      <button
        v-if="!disabled"
        type="button"
        class="px-1 text-dimmed hover:text-error"
        aria-label="Remove file"
        @click.stop="removeMedia(id)"
      >
        <UIcon name="i-ph-x" class="size-3" />
      </button>
    </div>
    <UButton
      v-if="!disabled && (effectiveItemId || ensureItemId)"
      icon="i-ph-plus"
      :label="list.length ? undefined : 'Add media'"
      size="xs"
      color="neutral"
      variant="ghost"
      :loading="mediaBusy"
      @click.stop="openMediaPicker"
    />
    <span v-else-if="!disabled && !effectiveItemId" class="text-xs text-dimmed">Save row first</span>
    <DataMediaPicker
      v-if="effectiveItemId && !disabled"
      v-model:open="mediaOpen"
      :item-id="effectiveItemId"
      title="Attach media or file"
      @select="onAttachMedia"
    />
  </div>

  <USelectMenu
    v-else-if="field.type === 'person'"
    :model-value="list"
    :items="memberOptions"
    value-key="value"
    multiple
    :variant="variant"
    :placeholder="disabled ? '' : 'Choose people'"
    :aria-label="field.name"
    :disabled="disabled"
    class="w-full min-w-0"
    :ui="cell ? { base: 'min-h-9 px-3', trailingIcon: 'opacity-0 group-hover:opacity-100' } : undefined"
    @update:model-value="commitList($event)"
  />
  <DataRelationPicker v-else-if="field.type === 'relation'" :field="field" :model-value="list" :linked="linked" :disabled="disabled" :cell="cell" @update:model-value="emit('update', $event)" @linked="emit('linked', $event)" />

  <!-- Text / Number / URL / Email / Phone with hover quick-open link button -->
  <div v-else class="group/scalar relative flex w-full min-w-0 items-center">
    <UInput
      :model-value="text"
      :variant="variant"
      :type="fieldInputType(field.type)"
      :aria-label="field.name"
      :disabled="disabled"
      :placeholder="cell || disabled ? undefined : field.type === 'url' ? 'https://' : field.type === 'email' ? 'name@example.com' : undefined"
      class="w-full min-w-0"
      :ui="quickActionHref && cell ? { base: 'h-9 ps-3 pe-8' } : cellUi"
      @change="commitInput"
      @keydown="onInputKeydown"
    />
    <a
      v-if="quickActionHref"
      :href="quickActionHref"
      :target="field.type === 'url' ? '_blank' : undefined"
      rel="noopener noreferrer"
      class="absolute end-1.5 flex size-6 items-center justify-center rounded bg-elevated/90 text-muted opacity-0 shadow-xs transition-opacity hover:text-primary group-hover/scalar:opacity-100 focus-visible:opacity-100"
      :aria-label="`Open ${field.name}`"
      @click.stop
    >
      <UIcon :name="quickActionIcon" class="size-3.5" />
    </a>
  </div>
</template>
