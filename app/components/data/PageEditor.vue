<script setup lang="ts">
import type { Editor } from '@tiptap/core'
import type { EditorCustomHandlers, EditorMentionMenuItem, EditorSuggestionMenuItem, EditorToolbarItem } from '@nuxt/ui'
import { useQuery, useQueryClient } from '@tanstack/vue-query'
import { itemPath, type ItemAttachmentDTO } from '~~/shared/data-items'
import { boardPath, databasePath } from '~~/shared/paths'
import { Permission } from '~~/shared/permissions'
import type { DatabaseDTO, DataResourcesDTO, MemberDTO, TaskBoardDTO, TaskDTO } from '~~/shared/types'
import { createNotionExtensions } from '~/utils/notion-editor-extensions'
import { uploadFileForItem } from '~/utils/item-file-upload'

const props = withDefaults(defineProps<{
  itemId: string
  editable?: boolean
  placeholder?: string
  compact?: boolean
}>(), { editable: false, placeholder: "Type '/' for commands, '@' to link…", compact: false })

const modelValue = defineModel<string>({ default: '' })
const emit = defineEmits<{ change: [] }>()

const { api } = useApi()
const { serverId } = useServer()
const { can } = useRoleGrants()
const qc = useQueryClient()
const toast = useToast()

const extensions = createNotionExtensions()
const activeEditor = shallowRef<Editor | null>(null)
const mediaPickerOpen = ref(false)
const embedPickerRef = ref<{ openPicker: () => void } | null>(null)
const uploadingImage = ref(false)
const lightboxSrc = ref<string | null>(null)
const lightboxOpen = computed({
  get: () => Boolean(lightboxSrc.value),
  set: (value: boolean) => { if (!value) lightboxSrc.value = null },
})

// Inline /database creation modal
const inlineDbOpen = ref(false)
const inlineDbName = ref('')
const inlineDbPreset = ref<'blank' | 'tracker' | 'content'>('tracker')
const inlineDbBusy = ref(false)

// Create Task from selected text modal
const createTaskOpen = ref(false)
const createTaskTitle = ref('')
const createTaskDesc = ref('')
const createTaskBoardId = ref('')
const createTaskBusy = ref(false)

const resourcesQ = useQuery({
  queryKey: computed(() => ['data-resources', serverId.value]),
  queryFn: () => api<DataResourcesDTO>(`/api/servers/${serverId.value}/data-resources`),
  enabled: computed(() => Boolean(serverId.value && props.editable)),
})

const membersQ = useQuery({
  queryKey: computed(() => ['members', serverId.value]),
  queryFn: () => api<{ members: MemberDTO[] }>(`/api/servers/${serverId.value}/members`),
  enabled: computed(() => Boolean(serverId.value && props.editable)),
})

const boardsQ = useQuery({
  queryKey: computed(() => ['boards', serverId.value]),
  queryFn: () => api<{ boards: TaskBoardDTO[] }>(`/api/servers/${serverId.value}/boards`),
  enabled: computed(() => Boolean(serverId.value && can(Permission.readTasks))),
})
const activeBoards = computed(() => (boardsQ.data.value?.boards ?? []).filter(board => !board.archivedAt))

async function submitInlineDatabase() {
  const name = inlineDbName.value.trim()
  if (!name || !serverId.value || inlineDbBusy.value) return
  inlineDbBusy.value = true
  try {
    const presetFields = inlineDbPreset.value === 'tracker'
      ? [
          { name: 'Status', type: 'select', options: ['To do', 'In progress', 'Done'] },
          { name: 'Owner', type: 'person', options: [] },
          { name: 'Due date', type: 'date', options: [] },
        ]
      : inlineDbPreset.value === 'content'
        ? [
            { name: 'Stage', type: 'select', options: ['Idea', 'Draft', 'Review', 'Published'] },
            { name: 'Link', type: 'url', options: [] },
            { name: 'Files', type: 'media', options: [] },
          ]
        : []
    const { database } = await api<{ database: DatabaseDTO }>(`/api/servers/${serverId.value}/databases`, {
      method: 'POST',
      body: { name, fields: presetFields },
    })
    await qc.invalidateQueries({ queryKey: ['data-resources'] })
    activeEditor.value?.chain().focus().insertContent({
      type: 'pageEmbed',
      attrs: {
        resourceType: 'database_view',
        resourceId: database.id,
        viewId: `default:${database.id}`,
        label: database.name,
      },
    }).run()
    emit('change')
    inlineDbOpen.value = false
    inlineDbName.value = ''
  }
  catch (error) {
    toast.add({ title: errorMessage(error), color: 'error' })
  }
  finally {
    inlineDbBusy.value = false
  }
}

async function submitTaskFromSelection() {
  const title = createTaskTitle.value.trim()
  const boardId = createTaskBoardId.value || activeBoards.value[0]?.id || ''
  if (!title || !boardId || createTaskBusy.value) return
  createTaskBusy.value = true
  try {
    const { task } = await api<{ task: TaskDTO }>(`/api/boards/${boardId}/tasks`, {
      method: 'POST',
      body: { title, description: createTaskDesc.value.trim() },
    })
    try {
      await api('/api/data-references', {
        method: 'POST',
        body: {
          source: { type: 'item', id: props.itemId },
          target: { type: 'task', id: task.id },
        },
      })
    }
    catch {
      // Linking is best-effort if references are at capacity
    }
    await Promise.all([
      qc.invalidateQueries({ queryKey: ['boards'] }),
      qc.invalidateQueries({ queryKey: ['data-references'] }),
    ])
    createTaskOpen.value = false
    toast.add({
      title: `Created task #${task.number}`,
      description: task.title,
      color: 'success',
      actions: [{ label: 'Open', onClick: () => void navigateTo(`${boardPath(task.boardId)}&task=${encodeURIComponent(task.id)}`) }],
    })
  }
  catch (error) {
    toast.add({ title: errorMessage(error), color: 'error' })
  }
  finally {
    createTaskBusy.value = false
  }
}

function insertAttachmentImage(attachment: ItemAttachmentDTO) {
  const editor = activeEditor.value
  if (!editor || !props.editable) return
  if (attachment.contentType.startsWith('image/')) {
    editor.chain().focus().setImage({ src: attachment.url, alt: attachment.filename, title: attachment.filename }).run()
  }
  else {
    editor.chain().focus().insertContent(`<p><a href="${attachment.url}">${attachment.filename}</a></p>`).run()
  }
  emit('change')
}

async function uploadAndInsertFiles(files: File[], editor: Editor) {
  const images = files.filter(file => file.type.startsWith('image/'))
  if (!images.length || !props.editable) return
  uploadingImage.value = true
  try {
    for (const file of images) {
      const attachment = await uploadFileForItem(api, props.itemId, file)
      editor.chain().focus().setImage({ src: attachment.url, alt: attachment.filename, title: attachment.filename }).run()
    }
    emit('change')
  }
  catch (error) {
    toast.add({ title: 'Could not upload image', description: errorMessage(error), color: 'error' })
  }
  finally {
    uploadingImage.value = false
  }
}

const editorProps = computed(() => ({
  handlePaste: (view: { state: unknown }, event: ClipboardEvent) => {
    if (!props.editable || !activeEditor.value) return false
    const files = [...(event.clipboardData?.files ?? [])].filter(file => file.type.startsWith('image/'))
    if (!files.length) return false
    event.preventDefault()
    void uploadAndInsertFiles(files, activeEditor.value)
    return true
  },
  handleDrop: (_view: unknown, event: DragEvent) => {
    if (!props.editable || !activeEditor.value) return false
    const files = [...(event.dataTransfer?.files ?? [])].filter(file => file.type.startsWith('image/'))
    if (!files.length) return false
    event.preventDefault()
    void uploadAndInsertFiles(files, activeEditor.value)
    return true
  },
}))

const customHandlers = {
  highlight: {
    canExecute: (editor: Editor) => editor.can().chain().focus().toggleHighlight().run(),
    execute: (editor: Editor) => editor.chain().focus().toggleHighlight(),
    isActive: (editor: Editor) => editor.isActive('highlight'),
  },
  callout: {
    canExecute: () => true,
    execute: (editor: Editor) => editor.chain().focus().insertContent({ type: 'callout', attrs: { color: 'blue' }, content: [{ type: 'paragraph' }] }),
    isActive: (editor: Editor) => editor.isActive('callout'),
  },
  toggleBlock: {
    canExecute: () => true,
    execute: (editor: Editor) => editor.chain().focus().insertContent({
      type: 'toggleBlock',
      attrs: { open: true },
      content: [
        { type: 'toggleSummary', content: [{ type: 'text', text: 'Toggle title' }] },
        { type: 'toggleBody', content: [{ type: 'paragraph' }] },
      ],
    }),
    isActive: (editor: Editor) => editor.isActive('toggleBlock'),
  },
  simpleTable: {
    canExecute: () => true,
    execute: (editor: Editor) => editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }),
    isActive: (editor: Editor) => editor.isActive('table'),
  },
  mediaImage: {
    canExecute: () => props.editable,
    execute: (editor: Editor) => {
      activeEditor.value = editor
      mediaPickerOpen.value = true
      return editor.chain()
    },
    isActive: () => false,
  },
  embedResource: {
    canExecute: () => props.editable,
    execute: (editor: Editor) => {
      activeEditor.value = editor
      embedPickerRef.value?.openPicker()
      return editor.chain()
    },
    isActive: () => false,
  },
  createInlineDatabase: {
    canExecute: () => props.editable && can(Permission.manageDatabases),
    execute: (editor: Editor) => {
      activeEditor.value = editor
      inlineDbName.value = ''
      inlineDbOpen.value = true
      return editor.chain()
    },
    isActive: () => false,
  },
  createTaskFromSelection: {
    canExecute: (editor: Editor) => props.editable && can(Permission.writeTasks) && !editor.state.selection.empty,
    execute: (editor: Editor) => {
      activeEditor.value = editor
      const { from, to } = editor.state.selection
      const selected = editor.state.doc.textBetween(from, to, ' ').trim()
      if (!selected) return editor.chain()
      createTaskTitle.value = selected.slice(0, 160)
      createTaskDesc.value = selected.length > 160 ? selected : ''
      createTaskBoardId.value = activeBoards.value[0]?.id ?? ''
      createTaskOpen.value = true
      return editor.chain()
    },
    isActive: () => false,
  },
} satisfies EditorCustomHandlers

const bubbleToolbarItems: EditorToolbarItem<typeof customHandlers>[][] = [
  [
    {
      icon: 'i-ph-text-h',
      tooltip: { text: 'Turn into' },
      content: { align: 'start' },
      items: [
        { kind: 'paragraph', label: 'Text', icon: 'i-ph-text-t' },
        { kind: 'heading', level: 1, label: 'Heading 1', icon: 'i-ph-text-h-one' },
        { kind: 'heading', level: 2, label: 'Heading 2', icon: 'i-ph-text-h-two' },
        { kind: 'heading', level: 3, label: 'Heading 3', icon: 'i-ph-text-h-three' },
        { kind: 'bulletList', label: 'Bullet list', icon: 'i-ph-list-bullets' },
        { kind: 'orderedList', label: 'Numbered list', icon: 'i-ph-list-numbers' },
        { kind: 'taskList', label: 'To-do list', icon: 'i-ph-check-square' },
        { kind: 'blockquote', label: 'Quote', icon: 'i-ph-quotes' },
        { kind: 'codeBlock', label: 'Code block', icon: 'i-ph-code-block' },
      ],
    },
  ],
  [
    { kind: 'mark', mark: 'bold', icon: 'i-ph-text-b', tooltip: { text: 'Bold' } },
    { kind: 'mark', mark: 'italic', icon: 'i-ph-text-italic', tooltip: { text: 'Italic' } },
    { kind: 'mark', mark: 'underline', icon: 'i-ph-text-underline', tooltip: { text: 'Underline' } },
    { kind: 'mark', mark: 'strike', icon: 'i-ph-text-strikethrough', tooltip: { text: 'Strikethrough' } },
    { kind: 'mark', mark: 'code', icon: 'i-ph-code', tooltip: { text: 'Inline code' } },
    { kind: 'highlight', icon: 'i-ph-highlighter-circle', tooltip: { text: 'Highlight' } },
  ],
  [
    { kind: 'link', icon: 'i-ph-link', tooltip: { text: 'Link' } },
    { kind: 'clearFormatting', icon: 'i-ph-eraser', tooltip: { text: 'Clear formatting' } },
  ],
  [
    { kind: 'createTaskFromSelection', icon: 'i-ph-check-square-offset', tooltip: { text: 'Create Task from selection' } },
  ],
]

const slashItems: EditorSuggestionMenuItem<typeof customHandlers>[][] = [
  [
    { type: 'label', label: 'Basic blocks' },
    { kind: 'paragraph', label: 'Text', description: 'Plain paragraph', icon: 'i-ph-text-t' },
    { kind: 'heading', level: 1, label: 'Heading 1', description: 'Large section title', icon: 'i-ph-text-h-one' },
    { kind: 'heading', level: 2, label: 'Heading 2', description: 'Medium heading', icon: 'i-ph-text-h-two' },
    { kind: 'heading', level: 3, label: 'Heading 3', description: 'Small heading', icon: 'i-ph-text-h-three' },
    { kind: 'taskList', label: 'To-do list', description: 'Track checkboxes', icon: 'i-ph-check-square' },
    { kind: 'bulletList', label: 'Bullet list', description: 'Unordered list', icon: 'i-ph-list-bullets' },
    { kind: 'orderedList', label: 'Numbered list', description: 'Ordered list', icon: 'i-ph-list-numbers' },
  ],
  [
    { type: 'label', label: 'Structure & Media' },
    { kind: 'mediaImage', label: 'Image or file', description: 'Upload or pick from Media', icon: 'i-ph-image' },
    { kind: 'callout', label: 'Callout', description: 'Highlighted note box', icon: 'i-ph-info' },
    { kind: 'toggleBlock', label: 'Toggle list', description: 'Collapsible section', icon: 'i-ph-caret-circle-right' },
    { kind: 'simpleTable', label: 'Table', description: 'Simple inline table', icon: 'i-ph-grid-four' },
    { kind: 'blockquote', label: 'Quote', description: 'Quoted block', icon: 'i-ph-quotes' },
    { kind: 'codeBlock', label: 'Code block', description: 'Monospace code', icon: 'i-ph-code-block' },
    { kind: 'horizontalRule', label: 'Divider', description: 'Visual separator', icon: 'i-ph-minus' },
  ],
  [
    { type: 'label', label: 'Zugoid embeds' },
    { kind: 'createInlineDatabase', label: 'Database — inline', description: 'Create a new database right inside this page', icon: 'i-ph-database' },
    { kind: 'embedResource', label: 'Database view or App', description: 'Embed a live Table, Board, Gallery, Calendar, List, or App', icon: 'i-ph-table' },
  ],
]

const mentionItems = computed<EditorMentionMenuItem[]>(() => {
  const list: EditorMentionMenuItem[] = []
  for (const item of resourcesQ.data.value?.items ?? []) {
    if (item.id === props.itemId) continue
    list.push({
      id: `item:${item.id}`,
      label: item.title || 'Untitled',
      description: item.kind === 'canvas' ? 'Canvas' : 'Page',
      icon: item.kind === 'canvas' ? 'i-ph-selection-background' : 'i-ph-file-text',
    })
  }
  for (const db of resourcesQ.data.value?.databases ?? []) {
    if (db.archivedAt) continue
    list.push({
      id: `database:${db.id}`,
      label: db.name,
      description: 'Database',
      icon: 'i-ph-table',
    })
  }
  for (const board of activeBoards.value) {
    for (const task of board.tasks) {
      if (task.archivedAt) continue
      list.push({
        id: `task:${task.id}`,
        label: `#${task.number} ${task.title}`,
        description: `Task · ${board.name}`,
        icon: 'i-ph-check-square',
      })
    }
  }
  for (const member of membersQ.data.value?.members ?? []) {
    list.push({
      id: `person:${member.user.id}`,
      label: member.user.displayName,
      description: 'Member',
      icon: 'i-ph-user',
    })
  }
  return list
})

function handleContentClick(event: MouseEvent) {
  if (event.defaultPrevented || event.button !== 0 || !(event.target instanceof Element)) return

  const img = event.target.closest<HTMLImageElement>('img:not([data-notion-image])')
  if (img && img.src) {
    event.preventDefault()
    lightboxSrc.value = img.src
    return
  }

  const mention = event.target.closest<HTMLElement>('[data-type="mention"][data-id]')
  if (mention) {
    const rawId = mention.getAttribute('data-id') || ''
    if (rawId.startsWith('item:')) {
      event.preventDefault()
      void navigateTo(itemPath(rawId.slice(5)))
      return
    }
    if (rawId.startsWith('database:')) {
      event.preventDefault()
      void navigateTo(databasePath(rawId.slice(9)))
      return
    }
    if (rawId.startsWith('task:')) {
      event.preventDefault()
      const taskId = rawId.slice(5)
      const board = (boardsQ.data.value?.boards ?? []).find(b => b.tasks.some(t => t.id === taskId))
      if (board) void navigateTo(`${boardPath(board.id)}&task=${encodeURIComponent(taskId)}`)
      else void navigateTo(`/boards?task=${encodeURIComponent(taskId)}`)
      return
    }
  }

  const link = event.target.closest<HTMLAnchorElement>('a[href]')
  if (!link || link.target === '_blank') return
  if (link.getAttribute('href')?.startsWith('/')) {
    event.preventDefault()
    void navigateTo(link.getAttribute('href')!)
    return
  }
  if (!['http:', 'https:', 'mailto:', 'tel:'].includes(link.protocol)) return
  event.preventDefault()
  window.open(link.href, '_blank', 'noopener,noreferrer')
}

function onImageLightbox(event: Event) {
  const src = (event as CustomEvent<{ src?: string }>).detail?.src
  if (src) lightboxSrc.value = src
}

function onEditorCreate(editor: Editor) {
  activeEditor.value = editor
}

function openMediaPicker(editor: Editor) {
  activeEditor.value = editor
  mediaPickerOpen.value = true
}
</script>

<template>
  <div class="notion-page-editor relative" @zugoid:image-lightbox="onImageLightbox">
    <UEditor
      v-model="modelValue"
      :editable="editable"
      :image="false"
      :extensions="extensions"
      :handlers="customHandlers"
      :editor-props="editorProps"
      content-type="html"
      :placeholder="placeholder"
      :class="compact ? 'min-h-40' : 'min-h-64'"
      @create="({ editor }) => onEditorCreate(editor)"
      @update:model-value="emit('change')"
      @click.capture="handleContentClick"
    >
      <template #default="{ editor }">
        <UEditorDragHandle v-if="editable && !compact" :editor="editor" />
        <UEditorToolbar
          v-if="editable"
          :editor="editor"
          :items="bubbleToolbarItems"
          layout="bubble"
          class="rounded-lg border border-default bg-default/95 p-1 shadow-lg backdrop-blur"
        />
        <UEditorSuggestionMenu v-if="editable" :editor="editor" :items="slashItems" />
        <UEditorMentionMenu v-if="editable" :editor="editor" :items="mentionItems" />

        <div
          v-if="editable"
          class="mb-3 flex flex-wrap items-center gap-1 border-b border-default/60 pb-2 text-xs text-muted"
        >
          <UButton
            label="Image"
            icon="i-ph-image"
            color="neutral"
            variant="ghost"
            size="xs"
            :loading="uploadingImage"
            @click="openMediaPicker(editor)"
          />
          <DataPageEmbedPicker ref="embedPickerRef" :editor="editor" />
          <UButton
            label="To-do"
            icon="i-ph-check-square"
            color="neutral"
            variant="ghost"
            size="xs"
            @click="editor.chain().focus().toggleTaskList().run()"
          />
          <UButton
            label="Callout"
            icon="i-ph-info"
            color="neutral"
            variant="ghost"
            size="xs"
            @click="customHandlers.callout.execute(editor).run()"
          />
          <UButton
            label="Toggle"
            icon="i-ph-caret-circle-right"
            color="neutral"
            variant="ghost"
            size="xs"
            @click="customHandlers.toggleBlock.execute(editor).run()"
          />
          <UButton
            label="Table"
            icon="i-ph-grid-four"
            color="neutral"
            variant="ghost"
            size="xs"
            @click="customHandlers.simpleTable.execute(editor).run()"
          />
          <span class="ms-auto hidden text-[11px] text-dimmed sm:inline">Type / for blocks · @ to link · paste images</span>
        </div>
      </template>
    </UEditor>

    <DataMediaPicker
      v-if="editable"
      v-model:open="mediaPickerOpen"
      :item-id="itemId"
      title="Insert image or file"
      @select="insertAttachmentImage"
    />

    <UModal v-model:open="inlineDbOpen" title="Create inline database" description="Creates a real database in Data and embeds it right here.">
      <template #body>
        <form class="space-y-4" @submit.prevent="submitInlineDatabase">
          <UFormField label="Database name">
            <UInput v-model="inlineDbName" placeholder="e.g. Launch tracker, Competitors…" autofocus class="w-full" />
          </UFormField>
          <UFormField label="Starter fields">
            <div class="grid grid-cols-3 gap-2">
              <UButton
                v-for="preset in ([
                  { id: 'tracker', label: 'Tracker', icon: 'i-ph-kanban' },
                  { id: 'content', label: 'Content', icon: 'i-ph-article' },
                  { id: 'blank', label: 'Blank', icon: 'i-ph-table' },
                ] as const)"
                :key="preset.id"
                :label="preset.label"
                :icon="preset.icon"
                size="sm"
                :color="inlineDbPreset === preset.id ? 'primary' : 'neutral'"
                :variant="inlineDbPreset === preset.id ? 'soft' : 'outline'"
                @click="inlineDbPreset = preset.id"
              />
            </div>
          </UFormField>
          <div class="flex justify-end gap-2">
            <UButton color="neutral" variant="ghost" label="Cancel" @click="inlineDbOpen = false" />
            <UButton type="submit" label="Create & embed" :loading="inlineDbBusy" :disabled="!inlineDbName.trim()" />
          </div>
        </form>
      </template>
    </UModal>

    <UModal v-model:open="createTaskOpen" title="Create Task from selection" description="Creates a tracked Task and links it back to this page.">
      <template #body>
        <form class="space-y-4" @submit.prevent="submitTaskFromSelection">
          <UFormField label="Title">
            <UInput v-model="createTaskTitle" autofocus class="w-full" />
          </UFormField>
          <UFormField label="Board">
            <USelect
              v-model="createTaskBoardId"
              :items="activeBoards.map(b => ({ label: b.name, value: b.id }))"
              placeholder="Choose board"
              class="w-full"
            />
          </UFormField>
          <UFormField label="Description (optional)">
            <UTextarea v-model="createTaskDesc" :rows="3" class="w-full" />
          </UFormField>
          <div class="flex justify-end gap-2">
            <UButton color="neutral" variant="ghost" label="Cancel" @click="createTaskOpen = false" />
            <UButton type="submit" label="Create Task" :loading="createTaskBusy" :disabled="!createTaskTitle.trim() || !(createTaskBoardId || activeBoards.length)" />
          </div>
        </form>
      </template>
    </UModal>

    <UModal v-model:open="lightboxOpen" title="Image preview" :ui="{ content: 'sm:max-w-5xl' }">
      <template #body>
        <div v-if="lightboxSrc" class="flex items-center justify-center rounded-lg bg-black/20 p-2">
          <img :src="lightboxSrc" alt="" class="max-h-[78vh] max-w-full rounded object-contain">
        </div>
      </template>
    </UModal>
  </div>
</template>
