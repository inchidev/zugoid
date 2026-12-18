<script setup lang="ts">
import '@vue-flow/core/dist/style.css'
import '@vue-flow/core/dist/theme-default.css'
import '@vue-flow/controls/dist/style.css'
import '@vue-flow/minimap/dist/style.css'
import '@vue-flow/node-resizer/dist/style.css'

import { VueFlow, Handle, Position, MarkerType, useVueFlow, type Connection, type Edge, type Node } from '@vue-flow/core'
import { Background } from '@vue-flow/background'
import { Controls } from '@vue-flow/controls'
import { MiniMap } from '@vue-flow/minimap'
import { NodeResizer } from '@vue-flow/node-resizer'
import { getStroke } from 'perfect-freehand'
import { useQuery, useQueryClient } from '@tanstack/vue-query'
import { refDebounced } from '@vueuse/core'
import { canvasPath } from '~~/shared/paths'
import { Permission } from '~~/shared/permissions'
import type { ItemAttachmentDTO } from '~~/shared/data-items'
import type { DataSearchHit } from '~~/shared/data-search'
import type { CanvasDTO, CanvasEdgeDTO, CanvasNodeColor, CanvasNodeDTO, CanvasNodeKind, CanvasNodeMeta } from '~~/shared/types'
import { createCanvasNodeEditor, type CanvasNodePatch } from '~/utils/canvas-node-editor'
import { uploadFileForItem } from '~/utils/item-file-upload'

const props = defineProps<{ itemId: string }>()

const { api, serverUrl } = useApi()
const { serverId } = useServer()
const { can } = useRoleGrants()
const writable = computed(() => can(Permission.writeData))
const qc = useQueryClient()
const toast = useToast()

const flowId = computed(() => `zugoid-canvas-${props.itemId}`)
const { fitView, screenToFlowCoordinate, project, getViewport, getSelectedNodes, getSelectedEdges } = useVueFlow(flowId.value)

const selectedId = computed(() => props.itemId)
const canvasQ = useQuery({
  queryKey: computed(() => ['canvas', selectedId.value]),
  queryFn: () => api<{ canvas: CanvasDTO }>(`/api/items/${selectedId.value}/canvas`),
  enabled: computed(() => Boolean(selectedId.value)),
})
const activeCanvas = computed(() => canvasQ.data.value?.canvas.id === selectedId.value ? canvasQ.data.value.canvas : null)

const nodes = ref<CanvasNodeDTO[]>([])
const edges = ref<CanvasEdgeDTO[]>([])
const saving = ref(false)
const tool = ref<'select' | 'pan' | 'draw'>('select')
const drawColor = ref<CanvasNodeColor>('orange')
const drawWidth = ref(5)
const fullscreen = ref(false)
const showMinimap = ref(false)
const mediaPickerOpen = ref(false)
const entityPickerOpen = ref(false)
const entityQuery = ref('')
const debouncedEntityQuery = refDebounced(entityQuery, 200)
const lightboxSrc = ref<string | null>(null)
const lightboxOpen = computed({ get: () => Boolean(lightboxSrc.value), set: v => { if (!v) lightboxSrc.value = null } })
const selectedEdgeId = ref<string | null>(null)
const edgeLabelDraft = ref('')
const wrapperRef = ref<HTMLElement | null>(null)

const entitySearchQ = useQuery({
  queryKey: computed(() => ['canvas-entity-search', serverId.value, debouncedEntityQuery.value]),
  queryFn: () => api<{ hits: DataSearchHit[] }>('/api/data-search', { query: { q: debouncedEntityQuery.value } }),
  enabled: computed(() => entityPickerOpen.value && debouncedEntityQuery.value.trim().length >= 2),
})

const nodeEditors = new Map<string, ReturnType<typeof createCanvasNodeEditor>>()
const drafts = new Map<string, CanvasNodeDTO[]>()
const failedNodes = computed(() => nodes.value.filter(node => nodeEditors.get(node.id)?.state.error))

type NodeSnapshot = {
  kind: CanvasNodeKind
  content: string
  x: number
  y: number
  width: number
  height: number
  color: CanvasNodeColor
  meta: CanvasNodeMeta
}
type UndoEntry =
  | { type: 'create'; nodeIds: string[]; snapshots: NodeSnapshot[] }
  | { type: 'delete'; nodes: Array<{ id: string; snapshot: NodeSnapshot }> }
  | { type: 'patch'; changes: Array<{ nodeId: string; before: CanvasNodePatch; after: CanvasNodePatch }> }

const undoStack = ref<UndoEntry[]>([])
const redoStack = ref<UndoEntry[]>([])
const historyBusy = ref(false)
const dragStartPositions = new Map<string, { x: number; y: number }>()

function snapshotOf(node: CanvasNodeDTO): NodeSnapshot {
  const { resolved: _resolved, ...cleanMeta } = node.meta ?? {}
  return {
    kind: node.kind,
    content: node.content,
    x: node.x,
    y: node.y,
    width: node.width,
    height: node.height,
    color: node.color,
    meta: JSON.parse(JSON.stringify(cleanMeta)) as CanvasNodeMeta,
  }
}

function pushUndo(entry: UndoEntry) {
  if (historyBusy.value) return
  undoStack.value = [...undoStack.value.slice(-49), entry]
  redoStack.value = []
}

function remapNodeIdInHistory(oldId: string, newId: string) {
  for (const stack of [undoStack.value, redoStack.value]) {
    for (const entry of stack) {
      if (entry.type === 'create') entry.nodeIds = entry.nodeIds.map(id => id === oldId ? newId : id)
      else if (entry.type === 'delete') entry.nodes = entry.nodes.map(item => item.id === oldId ? { ...item, id: newId } : item)
      else if (entry.type === 'patch') entry.changes = entry.changes.map(c => c.nodeId === oldId ? { ...c, nodeId: newId } : c)
    }
  }
}

function editorFor(node: CanvasNodeDTO) {
  let editor = nodeEditors.get(node.id)
  if (!editor) {
    editor = createCanvasNodeEditor(node, async (patch, version) => {
      try {
        const result = await api<{ node: CanvasNodeDTO }>(`/api/canvas-nodes/${node.id}`, { method: 'PATCH', body: { ...patch, version } })
        return result.node
      }
      catch (error) { throw new Error(errorMessage(error), { cause: error }) }
    })
    nodeEditors.set(node.id, editor)
  }
  return editor
}

watch(activeCanvas, (canvas, previous) => {
  if (canvas?.id !== previous?.id) {
    for (const node of nodes.value) void editorFor(node).save()
    selectedEdgeId.value = null
    undoStack.value = []
    redoStack.value = []
  }
  if (canvas) {
    const list = canvas.nodes.map(node => {
      const editor = editorFor(node)
      editor.receive(node)
      return editor.state.node
    })
    for (const node of drafts.get(canvas.id) ?? []) {
      const editor = editorFor(node)
      if (!list.some(item => item.id === node.id) && (editor.isDirty() || editor.state.saving)) {
        editor.state.error = 'This item is no longer available. Your edits are kept here.'
        list.push(editor.state.node)
      }
    }
    drafts.set(canvas.id, list)
    nodes.value = list
  }
  else nodes.value = []
  edges.value = canvas?.edges.map(edge => ({ ...edge })) ?? []
}, { immediate: true })

const colorClasses: Record<CanvasNodeColor, string> = {
  neutral: 'border-default bg-default',
  orange: 'border-amber-500/50 bg-amber-500/10',
  blue: 'border-sky-500/50 bg-sky-500/10',
  green: 'border-emerald-500/50 bg-emerald-500/10',
  red: 'border-rose-500/50 bg-rose-500/10',
  purple: 'border-violet-500/50 bg-violet-500/10',
  teal: 'border-teal-500/50 bg-teal-500/10',
}

const strokeHex: Record<CanvasNodeColor, string> = {
  neutral: '#64748b',
  orange: '#f59e0b',
  blue: '#0ea5e9',
  green: '#10b981',
  red: '#f43f5e',
  purple: '#8b5cf6',
  teal: '#14b8a6',
}

function getSvgPathFromStroke(stroke: number[][]): string {
  if (!stroke.length) return ''
  const d = stroke.reduce<Array<string | number>>((acc, [x0, y0], i, arr) => {
    const [x1, y1] = arr[(i + 1) % arr.length]!
    acc.push(x0!, y0!, (x0! + x1!) / 2, (y0! + y1!) / 2)
    return acc
  }, ['M', ...stroke[0]!, 'Q'])
  d.push('Z')
  return d.join(' ')
}

function strokePathFor(points: Array<[number, number] | [number, number, number]> | undefined, size = 5): string {
  if (!points || points.length < 2) return ''
  return getSvgPathFromStroke(getStroke(points, { size, thinning: 0.45, smoothing: 0.5, streamline: 0.5 }))
}

const flowNodes = computed<Node<CanvasNodeDTO>[]>(() => nodes.value.map(node => ({
  id: node.id,
  type: node.kind,
  position: { x: node.x, y: node.y },
  data: node,
  style: { width: `${node.width}px`, height: `${node.height}px` },
  zIndex: node.kind === 'frame' ? -10 : node.kind === 'draw' ? 5 : 1,
  draggable: writable.value && tool.value === 'select',
  selectable: tool.value !== 'draw',
})))

const flowEdges = computed<Edge[]>(() => edges.value.map(edge => ({
  id: edge.id,
  source: edge.fromNodeId,
  target: edge.toNodeId,
  sourceHandle: edge.sourceHandle || 'right',
  targetHandle: edge.targetHandle || 'left',
  label: edge.label || undefined,
  type: 'smoothstep',
  animated: false,
  selected: selectedEdgeId.value === edge.id,
  markerEnd: MarkerType.ArrowClosed,
  style: { stroke: selectedEdgeId.value === edge.id ? 'var(--ui-primary)' : 'var(--ui-border-accented)', strokeWidth: 2 },
  labelStyle: { fill: 'var(--ui-text)', fontSize: '12px', fontWeight: 500 },
  labelBgStyle: { fill: 'var(--ui-bg)', fillOpacity: 0.92 },
  labelBgPadding: [6, 3] as [number, number],
  labelBgBorderRadius: 4,
})))

const selectedEdge = computed(() => edges.value.find(edge => edge.id === selectedEdgeId.value) ?? null)
watch(selectedEdge, (edge) => { edgeLabelDraft.value = edge?.label ?? '' })

function centerFlowCoords(): { x: number; y: number } {
  const rect = wrapperRef.value?.getBoundingClientRect()
  if (rect) {
    const pt = screenToFlowCoordinate({ x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 })
    const idx = nodes.value.length
    const col = idx % 3
    const row = Math.floor(idx / 3) % 3
    const offsetX = (col - 1) * 280
    const offsetY = (row - 1) * 180
    return { x: Math.round(pt.x - 120 + offsetX), y: Math.round(pt.y - 76 + offsetY) }
  }
  return { x: 120, y: 120 }
}

async function refresh(canvasId = selectedId.value) {
  await Promise.all([
    qc.invalidateQueries({ queryKey: ['data-resources'] }),
    qc.invalidateQueries({ queryKey: ['canvas', canvasId] }),
  ])
}

async function createNode(payload: {
  kind: CanvasNodeKind
  content?: string
  x?: number
  y?: number
  width?: number
  height?: number
  color?: CanvasNodeColor
  meta?: CanvasNodeMeta
}, recordHistory = true) {
  if (!writable.value || !activeCanvas.value || saving.value) return null
  const canvas = activeCanvas.value
  const pos = payload.x !== undefined && payload.y !== undefined ? { x: payload.x, y: payload.y } : centerFlowCoords()
  saving.value = true
  try {
    const result = await api<{ node: CanvasNodeDTO }>(`/api/items/${canvas.id}/nodes`, {
      method: 'POST',
      body: {
        kind: payload.kind,
        content: payload.content ?? '',
        x: Math.round(pos.x),
        y: Math.round(pos.y),
        width: payload.width,
        height: payload.height,
        color: payload.color ?? (payload.kind === 'note' ? 'orange' : 'neutral'),
        meta: payload.meta ?? {},
      },
    })
    if (selectedId.value === canvas.id) nodes.value.push(editorFor(result.node).state.node)
    if (recordHistory) pushUndo({ type: 'create', nodeIds: [result.node.id], snapshots: [snapshotOf(result.node)] })
    void refresh(canvas.id)
    if (payload.kind === 'note' || payload.kind === 'text') {
      await nextTick()
      document.querySelector<HTMLTextAreaElement>(`[data-canvas-node="${result.node.id}"] textarea`)?.focus()
    }
    return result.node
  }
  catch (error) {
    toast.add({ title: errorMessage(error), color: 'error' })
    return null
  }
  finally {
    saving.value = false
  }
}

async function patchNode(node: CanvasNodeDTO, patch: CanvasNodePatch, recordHistory = false) {
  if (!writable.value) return
  const before: CanvasNodePatch = {}
  if (recordHistory) {
    for (const key of Object.keys(patch) as Array<keyof CanvasNodePatch>) {
      ;(before as Record<string, unknown>)[key] = node[key]
    }
  }
  const editor = editorFor(node)
  Object.assign(editor.state.node, patch)
  await editor.save()
  if (recordHistory) pushUndo({ type: 'patch', changes: [{ nodeId: node.id, before, after: patch }] })
}

async function removeNodes(targets: CanvasNodeDTO[], recordHistory = true) {
  if (!writable.value || !targets.length) return
  const deletedRecords: Array<{ id: string; snapshot: NodeSnapshot }> = []
  let canvasId = selectedId.value
  for (const node of targets) {
    try {
      await editorFor(node).save()
      deletedRecords.push({ id: node.id, snapshot: snapshotOf(node) })
      canvasId = node.canvasId
      await api(`/api/canvas-nodes/${node.id}`, { method: 'DELETE' })
      nodeEditors.delete(node.id)
      drafts.set(node.canvasId, (drafts.get(node.canvasId) ?? []).filter(item => item.id !== node.id))
      if (selectedId.value === node.canvasId) {
        nodes.value = nodes.value.filter(item => item.id !== node.id)
        edges.value = edges.value.filter(edge => edge.fromNodeId !== node.id && edge.toNodeId !== node.id)
      }
    }
    catch (error) { toast.add({ title: errorMessage(error), color: 'error' }) }
  }
  if (recordHistory && deletedRecords.length) pushUndo({ type: 'delete', nodes: deletedRecords })
  void refresh(canvasId)
}

async function removeNode(node: CanvasNodeDTO) {
  await removeNodes([node], true)
}

async function duplicateSelectedNodes() {
  if (!writable.value || !activeCanvas.value) return
  const selectedIds = new Set(getSelectedNodes.value.map(n => n.id))
  const targets = nodes.value.filter(n => selectedIds.has(n.id))
  if (!targets.length) return
  const createdIds: string[] = []
  const createdSnapshots: NodeSnapshot[] = []
  for (const node of targets) {
    const snap = snapshotOf(node)
    const created = await createNode({ ...snap, x: snap.x + 32, y: snap.y + 32 }, false)
    if (created) {
      createdIds.push(created.id)
      createdSnapshots.push(snapshotOf(created))
    }
  }
  if (createdIds.length) pushUndo({ type: 'create', nodeIds: createdIds, snapshots: createdSnapshots })
}

async function runUndo() {
  if (!writable.value || historyBusy.value || !undoStack.value.length) return
  const entry = undoStack.value[undoStack.value.length - 1]!
  undoStack.value = undoStack.value.slice(0, -1)
  historyBusy.value = true
  try {
    if (entry.type === 'create') {
      const targets = entry.nodeIds.map(id => nodes.value.find(n => n.id === id)).filter((n): n is CanvasNodeDTO => Boolean(n))
      await removeNodes(targets, false)
    }
    else if (entry.type === 'delete') {
      for (const record of entry.nodes) {
        const recreated = await createNode(record.snapshot, false)
        if (recreated) remapNodeIdInHistory(record.id, recreated.id)
      }
    }
    else if (entry.type === 'patch') {
      for (const change of entry.changes) {
        const target = nodes.value.find(n => n.id === change.nodeId)
        if (target) await patchNode(target, change.before, false)
      }
    }
    redoStack.value = [...redoStack.value.slice(-49), entry]
  }
  finally {
    historyBusy.value = false
  }
}

async function runRedo() {
  if (!writable.value || historyBusy.value || !redoStack.value.length) return
  const entry = redoStack.value[redoStack.value.length - 1]!
  redoStack.value = redoStack.value.slice(0, -1)
  historyBusy.value = true
  try {
    if (entry.type === 'create') {
      const nextIds: string[] = []
      for (const [idx, snap] of entry.snapshots.entries()) {
        const recreated = await createNode(snap, false)
        if (recreated) {
          nextIds.push(recreated.id)
          if (entry.nodeIds[idx]) remapNodeIdInHistory(entry.nodeIds[idx]!, recreated.id)
        }
      }
      entry.nodeIds = nextIds
    }
    else if (entry.type === 'delete') {
      const targets = entry.nodes.map(r => nodes.value.find(n => n.id === r.id)).filter((n): n is CanvasNodeDTO => Boolean(n))
      await removeNodes(targets, false)
    }
    else if (entry.type === 'patch') {
      for (const change of entry.changes) {
        const target = nodes.value.find(n => n.id === change.nodeId)
        if (target) await patchNode(target, change.after, false)
      }
    }
    undoStack.value = [...undoStack.value.slice(-49), entry]
  }
  finally {
    historyBusy.value = false
  }
}

async function onConnect(connection: Connection) {
  if (!writable.value || !activeCanvas.value || !connection.source || !connection.target || connection.source === connection.target) return
  try {
    const result = await api<{ edge: CanvasEdgeDTO }>(`/api/items/${activeCanvas.value.id}/edges`, {
      method: 'POST',
      body: {
        fromNodeId: connection.source,
        toNodeId: connection.target,
        sourceHandle: connection.sourceHandle || 'right',
        targetHandle: connection.targetHandle || 'left',
      },
    })
    edges.value.push(result.edge)
    void refresh(activeCanvas.value.id)
  }
  catch (error) { toast.add({ title: errorMessage(error), color: 'error' }) }
}

async function saveEdgeLabel() {
  const edge = selectedEdge.value
  if (!edge || !writable.value) return
  try {
    const { edge: updated } = await api<{ edge: CanvasEdgeDTO }>(`/api/canvas-edges/${edge.id}`, {
      method: 'PATCH',
      body: { label: edgeLabelDraft.value.trim() || null },
    })
    edges.value = edges.value.map(item => item.id === updated.id ? updated : item)
  }
  catch (error) { toast.add({ title: errorMessage(error), color: 'error' }) }
}

async function removeEdge(edgeId: string) {
  if (!writable.value) return
  try {
    await api(`/api/canvas-edges/${edgeId}`, { method: 'DELETE' })
    edges.value = edges.value.filter(edge => edge.id !== edgeId)
    if (selectedEdgeId.value === edgeId) selectedEdgeId.value = null
    if (activeCanvas.value) void refresh(activeCanvas.value.id)
  }
  catch (error) { toast.add({ title: errorMessage(error), color: 'error' }) }
}

function onNodeDragStart(event: { nodes?: Node<CanvasNodeDTO>[]; node: Node<CanvasNodeDTO> }) {
  const moved = event.nodes?.length ? event.nodes : [event.node]
  for (const flowNode of moved) {
    const target = nodes.value.find(item => item.id === flowNode.id)
    if (target) dragStartPositions.set(target.id, { x: target.x, y: target.y })
  }
}

function onNodeDragStop(event: { nodes?: Node<CanvasNodeDTO>[]; node: Node<CanvasNodeDTO> }) {
  const moved = event.nodes?.length ? event.nodes : [event.node]
  const changes: Array<{ nodeId: string; before: CanvasNodePatch; after: CanvasNodePatch }> = []
  for (const flowNode of moved) {
    const target = nodes.value.find(item => item.id === flowNode.id)
    if (!target) continue
    const before = dragStartPositions.get(target.id) ?? { x: target.x, y: target.y }
    dragStartPositions.delete(target.id)
    const x = Math.round(flowNode.position.x)
    const y = Math.round(flowNode.position.y)
    if (x !== before.x || y !== before.y) {
      changes.push({ nodeId: target.id, before, after: { x, y } })
      void patchNode(target, { x, y }, false)
    }
  }
  if (changes.length) pushUndo({ type: 'patch', changes })
}

function onNodeResizeEnd(node: CanvasNodeDTO, event: { params: { x: number; y: number; width: number; height: number } }) {
  const { x, y, width, height } = event.params
  void patchNode(node, { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) }, true)
}

function onPaneDoubleClick(event: MouseEvent) {
  if (!writable.value || tool.value !== 'select') return
  const pt = screenToFlowCoordinate({ x: event.clientX, y: event.clientY })
  void createNode({ kind: 'note', x: pt.x - 120, y: pt.y - 76 })
}

// --- Media & Image drop/paste ---
async function addImageAttachment(attachment: ItemAttachmentDTO, position?: { x: number; y: number }) {
  const maxW = 380
  const aspect = attachment.width && attachment.height ? attachment.width / attachment.height : 4 / 3
  const width = Math.min(maxW, Math.max(180, attachment.width || 320))
  const height = Math.max(120, Math.round(width / aspect) + 34)
  await createNode({
    kind: 'image',
    content: '',
    x: position?.x,
    y: position?.y,
    width,
    height,
    color: 'neutral',
    meta: {
      attachmentId: attachment.id,
      url: attachment.url,
      thumbUrl: attachment.thumbUrl,
      filename: attachment.filename,
    },
  })
}

async function uploadImageFiles(files: File[], position?: { x: number; y: number }) {
  const images = files.filter(file => file.type.startsWith('image/'))
  if (!images.length || !writable.value) return
  for (const [idx, file] of images.entries()) {
    try {
      const attachment = await uploadFileForItem(api, props.itemId, file)
      await addImageAttachment(attachment, position ? { x: position.x + idx * 32, y: position.y + idx * 32 } : undefined)
    }
    catch (error) {
      toast.add({ title: 'Could not upload image', description: errorMessage(error), color: 'error' })
    }
  }
}

function onDropFiles(event: DragEvent) {
  const files = [...(event.dataTransfer?.files ?? [])].filter(file => file.type.startsWith('image/'))
  if (!files.length) return
  event.preventDefault()
  const pt = screenToFlowCoordinate({ x: event.clientX, y: event.clientY })
  void uploadImageFiles(files, { x: pt.x - 160, y: pt.y - 120 })
}

function onPaste(event: ClipboardEvent) {
  if (!writable.value) return
  const target = event.target as HTMLElement | null
  if (target && (target.tagName === 'TEXTAREA' || target.tagName === 'INPUT' || target.isContentEditable)) return
  const files = [...(event.clipboardData?.files ?? [])].filter(file => file.type.startsWith('image/'))
  if (!files.length) return
  event.preventDefault()
  void uploadImageFiles(files)
}

async function addEntityCard(hit: DataSearchHit) {
  entityPickerOpen.value = false
  entityQuery.value = ''
  if (hit.type === 'task') {
    await createNode({ kind: 'task', meta: { targetTaskId: hit.id }, color: 'blue' })
  }
  else if (hit.type === 'database') {
    await createNode({ kind: 'database', width: 560, height: 380, meta: { targetDatabaseId: hit.id }, color: 'neutral' })
  }
  else if (hit.type === 'item') {
    await createNode({ kind: 'item', meta: { targetItemId: hit.id }, color: 'neutral' })
  }
}

// --- Freehand drawing with perfect-freehand ---
const activeStroke = ref<Array<[number, number, number]>>([])
const drawing = ref(false)

function startDraw(event: PointerEvent) {
  if (tool.value !== 'draw' || !writable.value || event.button !== 0) return
  event.preventDefault()
  event.stopPropagation()
  const pt = screenToFlowCoordinate({ x: event.clientX, y: event.clientY })
  drawing.value = true
  activeStroke.value = [[pt.x, pt.y, event.pressure || 0.5]]
}

function moveDraw(event: PointerEvent) {
  if (!drawing.value) return
  const pt = screenToFlowCoordinate({ x: event.clientX, y: event.clientY })
  activeStroke.value = [...activeStroke.value, [pt.x, pt.y, event.pressure || 0.5]]
}

async function endDraw() {
  if (!drawing.value) return
  drawing.value = false
  const pts = activeStroke.value
  activeStroke.value = []
  if (pts.length < 3) return

  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
  for (const [x, y] of pts) {
    if (x < minX) minX = x
    if (y < minY) minY = y
    if (x > maxX) maxX = x
    if (y > maxY) maxY = y
  }
  const pad = Math.max(12, drawWidth.value * 2)
  const x = Math.round(minX - pad)
  const y = Math.round(minY - pad)
  const width = Math.max(48, Math.round(maxX - minX + pad * 2))
  const height = Math.max(48, Math.round(maxY - minY + pad * 2))
  const localPoints = pts.map(([px, py, p]): [number, number, number] => [Math.round((px - x) * 10) / 10, Math.round((py - y) * 10) / 10, Math.round(p * 100) / 100])

  await createNode({
    kind: 'draw',
    x,
    y,
    width,
    height,
    color: drawColor.value,
    meta: { points: localPoints, strokeWidth: drawWidth.value, strokeColor: strokeHex[drawColor.value] },
  })
}

const liveStrokePath = computed(() => {
  if (!drawing.value || activeStroke.value.length < 2) return ''
  const vp = getViewport()
  const screenPts = activeStroke.value.map(([x, y, p]) => [x * vp.zoom + vp.x, y * vp.zoom + vp.y, p] as [number, number, number])
  return strokePathFor(screenPts, drawWidth.value * vp.zoom)
})

function colorMenu(node: CanvasNodeDTO) {
  const colors: Array<{ label: string; value: CanvasNodeColor }> = [
    { label: 'Neutral', value: 'neutral' }, { label: 'Orange', value: 'orange' },
    { label: 'Blue', value: 'blue' }, { label: 'Green', value: 'green' },
    { label: 'Red', value: 'red' }, { label: 'Purple', value: 'purple' }, { label: 'Teal', value: 'teal' },
  ]
  return [colors.map(color => ({ label: color.label, onSelect: () => void patchNode(node, { color: color.value }) }))]
}

async function retryNode(node: CanvasNodeDTO) {
  if (!writable.value) return
  try {
    const result = await api<{ canvas: CanvasDTO }>(`/api/items/${node.canvasId}/canvas`)
    const latest = result.canvas.nodes.find(item => item.id === node.id)
    if (!latest) return
    const editor = editorFor(node)
    editor.receive(latest)
    await editor.save(true)
    await refresh(node.canvasId)
  }
  catch (error) { toast.add({ title: errorMessage(error), color: 'error' }) }
}

async function discardNodeChanges(node: CanvasNodeDTO) {
  try {
    const result = await api<{ canvas: CanvasDTO }>(`/api/items/${node.canvasId}/canvas`)
    const latest = result.canvas.nodes.find(item => item.id === node.id)
    if (latest) editorFor(node).discard(latest)
    else nodes.value = nodes.value.filter(item => item.id !== node.id)
    await refresh(node.canvasId)
  }
  catch (error) { toast.add({ title: errorMessage(error), color: 'error' }) }
}

function onKeydown(event: KeyboardEvent) {
  const target = event.target as HTMLElement | null
  const typing = target && (target.tagName === 'TEXTAREA' || target.tagName === 'INPUT' || target.isContentEditable)
  if (event.key === 'Escape') {
    if (tool.value === 'draw') tool.value = 'select'
    else if (fullscreen.value) fullscreen.value = false
    selectedEdgeId.value = null
    return
  }
  if (typing) return
  const mod = event.metaKey || event.ctrlKey
  if (mod && event.key.toLowerCase() === 'z' && writable.value) {
    event.preventDefault()
    if (event.shiftKey) void runRedo()
    else void runUndo()
    return
  }
  if (mod && event.key.toLowerCase() === 'y' && writable.value) {
    event.preventDefault()
    void runRedo()
    return
  }
  if (mod && event.key.toLowerCase() === 'd' && writable.value) {
    event.preventDefault()
    void duplicateSelectedNodes()
    return
  }
  if (mod) return
  if (event.key === 'v' || event.key === 'V') tool.value = 'select'
  else if (event.key === 'h' || event.key === 'H') tool.value = 'pan'
  else if (event.key === 'd' || event.key === 'D') { if (writable.value) tool.value = 'draw' }
  else if ((event.key === 'Backspace' || event.key === 'Delete') && writable.value) {
    const selectedNodeIds = new Set(getSelectedNodes.value.map(n => n.id))
    const selectedNodes = nodes.value.filter(n => selectedNodeIds.has(n.id))
    const selectedEdgeIds = new Set<string>(getSelectedEdges.value.map(e => e.id))
    if (selectedEdgeId.value) selectedEdgeIds.add(selectedEdgeId.value)
    if (selectedNodes.length || selectedEdgeIds.size) {
      event.preventDefault()
      if (selectedNodes.length) void removeNodes(selectedNodes, true)
      for (const edgeId of selectedEdgeIds) void removeEdge(edgeId)
    }
  }
}

onMounted(() => {
  window.addEventListener('paste', onPaste)
  window.addEventListener('keydown', onKeydown)
  window.addEventListener('beforeunload', warnUnsavedChanges)
})

onBeforeUnmount(() => {
  window.removeEventListener('paste', onPaste)
  window.removeEventListener('keydown', onKeydown)
  window.removeEventListener('beforeunload', warnUnsavedChanges)
  for (const editor of nodeEditors.values()) void editor.save()
})

function warnUnsavedChanges(event: BeforeUnloadEvent) {
  if (![...nodeEditors.values()].some(editor => editor.isDirty() || editor.state.saving)) return
  event.preventDefault()
  event.returnValue = ''
}

onBeforeRouteLeave(async () => {
  await Promise.all([...nodeEditors.values()].map(editor => editor.save()))
  const unsaved = [...nodeEditors.values()].find(editor => editor.isDirty())
  if (unsaved) {
    toast.add({ title: 'Save your canvas changes before leaving.', color: 'error' })
    if (selectedId.value !== unsaved.state.node.canvasId) return canvasPath(unsaved.state.node.canvasId)
    return false
  }
})

// Keep project referenced for possible future coordinate helpers
void project
</script>

<template>
  <Teleport to="body" :disabled="!fullscreen">
    <div
      ref="wrapperRef"
      class="flex min-h-0 min-w-0 flex-col"
      :class="fullscreen ? 'fixed inset-0 z-[100] h-screen w-screen bg-default' : 'relative h-full bg-muted/20'"
      @dragover.prevent
      @drop="onDropFiles"
    >
    <div v-if="failedNodes.length" class="z-20 shrink-0 space-y-2 border-b border-default bg-default p-3">
      <UAlert v-for="node in failedNodes" :key="node.id" color="error" title="Canvas item not saved" :description="nodeEditors.get(node.id)?.state.error">
        <template #actions>
          <UButton color="neutral" variant="soft" label="Save my changes" @click="retryNode(node)" />
          <UButton color="neutral" variant="ghost" label="Discard" @click="discardNodeChanges(node)" />
        </template>
      </UAlert>
    </div>

    <div v-if="canvasQ.isPending.value" class="p-6"><LayoutSkeleton variant="cards" /></div>
    <LayoutLoadError v-else-if="canvasQ.error.value" message="Canvas did not load." :retry="() => canvasQ.refetch()" />
    <LayoutEmptyState v-else-if="!activeCanvas" icon="i-ph-selection-background" title="Canvas not found" description="It may have been removed or is outside your access." />

    <div v-else class="relative min-h-0 flex-1 overflow-hidden">
      <ClientOnly>
        <VueFlow
          :id="flowId"
          :nodes="flowNodes"
          :edges="flowEdges"
          :min-zoom="0.15"
          :max-zoom="3"
          :pan-on-drag="tool === 'pan' ? true : [1, 2]"
          :selection-on-drag="tool === 'select'"
          :zoom-on-double-click="false"
          :delete-key-code="null"
          fit-view-on-init
          class="size-full"
          @connect="onConnect"
          @node-drag-start="onNodeDragStart"
          @node-drag-stop="onNodeDragStop"
          @edge-click="({ edge }) => { selectedEdgeId = edge.id }"
          @pane-click="selectedEdgeId = null"
          @pane-dbl-click="onPaneDoubleClick"
        >
          <Background pattern-color="var(--ui-border)" :gap="24" :size="1.5" />
          <Controls position="top-right" />
          <MiniMap v-if="showMinimap" position="bottom-right" pannable zoomable />

          <!-- NOTE & TEXT NODES -->
          <template v-for="kind in (['note', 'text'] as const)" :key="kind" #[`node-${kind}`]="{ data, selected }">
            <div
              :data-canvas-node="data.id"
              class="group/node flex size-full flex-col rounded-xl border shadow-sm transition-shadow"
              :class="[
                kind === 'note' ? colorClasses[data.color as CanvasNodeColor] : 'border-transparent bg-transparent hover:border-default/60',
                selected ? 'ring-2 ring-primary' : '',
              ]"
            >
              <NodeResizer v-if="writable" :is-visible="selected" :min-width="140" :min-height="80" @resize-end="onNodeResizeEnd(data, $event)" />
              <Handle id="top" type="source" :position="Position.Top" class="!size-2.5 !bg-primary opacity-0 transition-opacity group-hover/node:opacity-100" />
              <Handle id="right" type="source" :position="Position.Right" class="!size-2.5 !bg-primary opacity-0 transition-opacity group-hover/node:opacity-100" />
              <Handle id="bottom" type="target" :position="Position.Bottom" class="!size-2.5 !bg-primary opacity-0 transition-opacity group-hover/node:opacity-100" />
              <Handle id="left" type="target" :position="Position.Left" class="!size-2.5 !bg-primary opacity-0 transition-opacity group-hover/node:opacity-100" />

              <div
                class="flex h-7 shrink-0 items-center gap-1 px-2"
                :class="kind === 'note' ? 'border-b border-default/60' : 'opacity-0 group-hover/node:opacity-100'"
              >
                <UIcon :name="kind === 'note' ? 'i-ph-note' : 'i-ph-text-t'" class="size-3.5 text-dimmed" />
                <span class="flex-1 text-[11px] font-medium text-dimmed">{{ kind === 'note' ? 'Note' : 'Text' }}</span>
                <UIcon v-if="nodeEditors.get(data.id)?.state.saving" name="i-ph-spinner-gap" class="size-3 animate-spin text-dimmed" />
                <UDropdownMenu v-if="writable && kind === 'note'" :items="colorMenu(data)">
                  <UButton color="neutral" variant="ghost" size="xs" icon="i-ph-palette" aria-label="Change color" class="nodrag" />
                </UDropdownMenu>
                <UButton v-if="writable" color="error" variant="ghost" size="xs" icon="i-ph-x" aria-label="Delete item" class="nodrag" @click.stop="removeNode(data)" />
              </div>
              <textarea
                v-model="data.content"
                :readonly="!writable"
                :aria-label="kind === 'note' ? 'Note content' : 'Text content'"
                class="nodrag nowheel min-h-0 flex-1 resize-none bg-transparent p-3 text-sm text-default outline-none placeholder:text-dimmed"
                :class="kind === 'text' ? 'text-base font-medium' : ''"
                :placeholder="kind === 'note' ? 'Write a note…' : 'Type text…'"
                @blur="patchNode(data, { content: data.content })"
              />
            </div>
          </template>

          <!-- IMAGE NODE -->
          <template #node-image="{ data, selected }">
            <div
              :data-canvas-node="data.id"
              class="group/node flex size-full flex-col overflow-hidden rounded-xl border border-default bg-default shadow-sm"
              :class="selected ? 'ring-2 ring-primary' : ''"
            >
              <NodeResizer v-if="writable" :is-visible="selected" :min-width="140" :min-height="100" keep-aspect-ratio @resize-end="onNodeResizeEnd(data, $event)" />
              <Handle id="top" type="source" :position="Position.Top" class="!size-2.5 !bg-primary opacity-0 transition-opacity group-hover/node:opacity-100" />
              <Handle id="right" type="source" :position="Position.Right" class="!size-2.5 !bg-primary opacity-0 transition-opacity group-hover/node:opacity-100" />
              <Handle id="bottom" type="target" :position="Position.Bottom" class="!size-2.5 !bg-primary opacity-0 transition-opacity group-hover/node:opacity-100" />
              <Handle id="left" type="target" :position="Position.Left" class="!size-2.5 !bg-primary opacity-0 transition-opacity group-hover/node:opacity-100" />

              <div class="relative min-h-0 flex-1 bg-muted/40">
                <img
                  v-if="data.meta?.url"
                  :src="serverUrl(data.meta.url)"
                  :alt="data.content || data.meta.filename || 'Canvas image'"
                  class="size-full object-cover"
                  draggable="false"
                >
                <div class="absolute end-1.5 top-1.5 flex items-center gap-1 opacity-0 transition-opacity group-hover/node:opacity-100">
                  <UButton
                    v-if="data.meta?.url"
                    color="neutral"
                    variant="solid"
                    size="xs"
                    icon="i-ph-arrows-out-simple"
                    aria-label="Preview image"
                    class="nodrag"
                    @click.stop="lightboxSrc = serverUrl(data.meta.url)"
                  />
                  <UButton
                    v-if="writable"
                    color="error"
                    variant="solid"
                    size="xs"
                    icon="i-ph-x"
                    aria-label="Delete image"
                    class="nodrag"
                    @click.stop="removeNode(data)"
                  />
                </div>
              </div>
              <input
                v-model="data.content"
                :readonly="!writable"
                placeholder="Add caption…"
                class="nodrag h-8 shrink-0 border-t border-default bg-default px-2.5 text-xs text-default outline-none placeholder:text-dimmed"
                @blur="patchNode(data, { content: data.content })"
              >
            </div>
          </template>

          <!-- LIVE ZUGOID ITEM & TASK CARDS -->
          <template v-for="kind in (['item', 'task'] as const)" :key="kind" #[`node-${kind}`]="{ data, selected }">
            <div
              :data-canvas-node="data.id"
              class="group/node flex size-full flex-col overflow-hidden rounded-xl border bg-default shadow-sm"
              :class="[colorClasses[data.color as CanvasNodeColor], selected ? 'ring-2 ring-primary' : '']"
            >
              <NodeResizer v-if="writable" :is-visible="selected" :min-width="200" :min-height="88" @resize-end="onNodeResizeEnd(data, $event)" />
              <Handle id="top" type="source" :position="Position.Top" class="!size-2.5 !bg-primary opacity-0 transition-opacity group-hover/node:opacity-100" />
              <Handle id="right" type="source" :position="Position.Right" class="!size-2.5 !bg-primary opacity-0 transition-opacity group-hover/node:opacity-100" />
              <Handle id="bottom" type="target" :position="Position.Bottom" class="!size-2.5 !bg-primary opacity-0 transition-opacity group-hover/node:opacity-100" />
              <Handle id="left" type="target" :position="Position.Left" class="!size-2.5 !bg-primary opacity-0 transition-opacity group-hover/node:opacity-100" />

              <div class="flex items-center gap-1.5 border-b border-default/60 px-2.5 py-1.5 text-xs text-muted">
                <UIcon :name="kind === 'task' ? 'i-ph-check-square' : 'i-ph-file-text'" class="size-3.5 shrink-0" />
                <span class="truncate">{{ data.meta?.resolved?.subtitle || (kind === 'task' ? 'Task' : 'Page') }}</span>
                <UBadge v-if="data.meta?.resolved?.status" :label="data.meta.resolved.status" size="xs" color="neutral" variant="subtle" class="ms-auto capitalize" />
                <UButton
                  v-if="data.meta?.resolved?.path"
                  :to="data.meta.resolved.path"
                  icon="i-ph-arrow-square-out"
                  size="xs"
                  color="neutral"
                  variant="ghost"
                  aria-label="Open"
                  class="nodrag"
                  :class="data.meta?.resolved?.status ? '' : 'ms-auto'"
                />
                <UButton v-if="writable" color="error" variant="ghost" size="xs" icon="i-ph-x" aria-label="Remove card" class="nodrag" @click.stop="removeNode(data)" />
              </div>
              <div class="flex min-h-0 flex-1 items-center gap-2 p-3">
                <span v-if="data.meta?.resolved?.icon" class="text-xl">{{ data.meta.resolved.icon }}</span>
                <p class="line-clamp-3 text-sm font-semibold text-highlighted">
                  {{ data.meta?.resolved?.title || 'Unavailable or no access' }}
                </p>
              </div>
            </div>
          </template>

          <!-- LIVE EMBEDDED DATABASE NODE -->
          <template #node-database="{ data, selected }">
            <div
              :data-canvas-node="data.id"
              class="group/node flex size-full flex-col overflow-hidden rounded-xl border border-default bg-default shadow-sm"
              :class="selected ? 'ring-2 ring-primary' : ''"
            >
              <NodeResizer v-if="writable" :is-visible="selected" :min-width="340" :min-height="220" @resize-end="onNodeResizeEnd(data, $event)" />
              <Handle id="top" type="source" :position="Position.Top" class="!size-2.5 !bg-primary opacity-0 transition-opacity group-hover/node:opacity-100" />
              <Handle id="right" type="source" :position="Position.Right" class="!size-2.5 !bg-primary opacity-0 transition-opacity group-hover/node:opacity-100" />
              <Handle id="bottom" type="target" :position="Position.Bottom" class="!size-2.5 !bg-primary opacity-0 transition-opacity group-hover/node:opacity-100" />
              <Handle id="left" type="target" :position="Position.Left" class="!size-2.5 !bg-primary opacity-0 transition-opacity group-hover/node:opacity-100" />

              <div class="flex shrink-0 items-center gap-1.5 border-b border-default/60 bg-elevated/40 px-2.5 py-1.5 text-xs text-muted">
                <UIcon name="i-ph-table" class="size-3.5 shrink-0 text-primary" />
                <span class="truncate font-semibold text-highlighted">{{ data.meta?.resolved?.title || 'Database' }}</span>
                <span v-if="data.meta?.resolved?.subtitle" class="truncate text-dimmed">· {{ data.meta.resolved.subtitle }}</span>
                <UButton
                  v-if="data.meta?.resolved?.path"
                  :to="data.meta.resolved.path"
                  icon="i-ph-arrow-square-out"
                  size="xs"
                  color="neutral"
                  variant="ghost"
                  aria-label="Open database"
                  class="nodrag ms-auto"
                />
                <UButton v-if="writable" color="error" variant="ghost" size="xs" icon="i-ph-x" aria-label="Remove database" class="nodrag" :class="data.meta?.resolved?.path ? '' : 'ms-auto'" @click.stop="removeNode(data)" />
              </div>
              <div class="nodrag nowheel min-h-0 flex-1 overflow-auto p-2">
                <DataEmbeddedTable
                  v-if="data.meta?.resolved?.databaseId && data.meta?.resolved?.viewId"
                  :database-id="data.meta.resolved.databaseId"
                  :view-id="data.meta.resolved.viewId"
                />
                <p v-else class="p-4 text-center text-xs text-muted">Database unavailable or outside your access.</p>
              </div>
            </div>
          </template>

          <!-- FRAME / GROUP NODE -->
          <template #node-frame="{ data, selected }">
            <div
              :data-canvas-node="data.id"
              class="group/node flex size-full flex-col rounded-2xl border-2 border-dashed"
              :class="[colorClasses[data.color as CanvasNodeColor], selected ? 'ring-2 ring-primary' : '']"
            >
              <NodeResizer v-if="writable" :is-visible="selected" :min-width="240" :min-height="160" @resize-end="onNodeResizeEnd(data, $event)" />
              <div class="flex items-center gap-1 px-3 py-2">
                <input
                  v-model="data.content"
                  :readonly="!writable"
                  placeholder="Group title…"
                  class="nodrag min-w-0 flex-1 bg-transparent text-xs font-semibold uppercase tracking-wide text-muted outline-none"
                  @blur="patchNode(data, { content: data.content })"
                >
                <UDropdownMenu v-if="writable" :items="colorMenu(data)">
                  <UButton color="neutral" variant="ghost" size="xs" icon="i-ph-palette" class="nodrag opacity-0 group-hover/node:opacity-100" />
                </UDropdownMenu>
                <UButton v-if="writable" color="error" variant="ghost" size="xs" icon="i-ph-x" class="nodrag opacity-0 group-hover/node:opacity-100" @click.stop="removeNode(data)" />
              </div>
            </div>
          </template>

          <!-- FREEHAND DRAW NODE -->
          <template #node-draw="{ data, selected }">
            <div
              :data-canvas-node="data.id"
              class="group/node relative size-full"
              :class="selected ? 'rounded ring-1 ring-primary/70' : ''"
            >
              <svg class="size-full overflow-visible" :viewBox="`0 0 ${data.width} ${data.height}`">
                <path
                  :d="strokePathFor(data.meta?.points, data.meta?.strokeWidth || 5)"
                  :fill="data.meta?.strokeColor || strokeHex[data.color as CanvasNodeColor] || '#f59e0b'"
                />
              </svg>
              <UButton
                v-if="writable && selected"
                color="error"
                variant="solid"
                size="xs"
                icon="i-ph-x"
                aria-label="Delete stroke"
                class="nodrag absolute -end-2 -top-2"
                @click.stop="removeNode(data)"
              />
            </div>
          </template>
        </VueFlow>
      </ClientOnly>

      <!-- Freehand Drawing Capture Overlay -->
      <div
        v-if="tool === 'draw' && writable"
        class="absolute inset-0 z-10 cursor-crosshair touch-none"
        @pointerdown="startDraw"
        @pointermove="moveDraw"
        @pointerup="endDraw"
        @pointercancel="endDraw"
      >
        <svg v-if="liveStrokePath" class="pointer-events-none size-full">
          <path :d="liveStrokePath" :fill="strokeHex[drawColor]" />
        </svg>
      </div>

      <!-- Selected Edge Mini-Toolbar -->
      <div
        v-if="selectedEdge && writable"
        class="absolute left-1/2 top-3 z-20 flex -translate-x-1/2 items-center gap-1.5 rounded-xl border border-default bg-default/95 px-2.5 py-1.5 shadow-lg backdrop-blur"
      >
        <UInput
          v-model="edgeLabelDraft"
          size="xs"
          placeholder="Arrow label…"
          class="w-40"
          @keydown.enter="saveEdgeLabel"
          @blur="saveEdgeLabel"
        />
        <UButton size="xs" color="error" variant="soft" icon="i-ph-trash" label="Delete arrow" @click="removeEdge(selectedEdge.id)" />
      </div>

      <!-- Empty Hint -->
      <div v-if="!nodes.length" class="pointer-events-none absolute inset-0 flex items-center justify-center">
        <div class="rounded-xl border border-dashed border-default bg-default/80 px-6 py-4 text-center text-sm text-muted backdrop-blur">
          Double-click anywhere to add a note, paste a screenshot with <kbd class="rounded border border-default px-1 text-xs">⌘V</kbd>, or use the toolbar below.
        </div>
      </div>

      <!-- Floating Bottom Dock (compact Figma / Excalidraw style pill) -->
      <div class="absolute bottom-4 left-1/2 z-20 flex max-w-[calc(100%-1.5rem)] -translate-x-1/2 flex-nowrap items-center gap-0.5 overflow-x-auto rounded-full border border-default bg-default/95 px-2 py-1 shadow-xl backdrop-blur">
        <UTooltip text="Select (V)">
          <UButton :color="tool === 'select' ? 'primary' : 'neutral'" :variant="tool === 'select' ? 'soft' : 'ghost'" size="xs" square icon="i-ph-cursor" aria-label="Select tool" @click="tool = 'select'" />
        </UTooltip>
        <UTooltip text="Pan (H)">
          <UButton :color="tool === 'pan' ? 'primary' : 'neutral'" :variant="tool === 'pan' ? 'soft' : 'ghost'" size="xs" square icon="i-ph-hand" aria-label="Pan tool" @click="tool = 'pan'" />
        </UTooltip>
        <UTooltip v-if="writable" text="Draw (D)">
          <UButton :color="tool === 'draw' ? 'primary' : 'neutral'" :variant="tool === 'draw' ? 'soft' : 'ghost'" size="xs" square icon="i-ph-pencil-simple" aria-label="Draw tool" @click="tool = tool === 'draw' ? 'select' : 'draw'" />
        </UTooltip>

        <template v-if="tool === 'draw' && writable">
          <span class="mx-1 h-4 w-px shrink-0 bg-default" />
          <button
            v-for="c in (['orange', 'blue', 'green', 'red', 'purple', 'neutral'] as const)"
            :key="c"
            type="button"
            class="size-4.5 shrink-0 rounded-full border-2 transition-transform hover:scale-110"
            :class="drawColor === c ? 'border-inverted scale-110' : 'border-transparent'"
            :style="{ backgroundColor: strokeHex[c] }"
            :aria-label="`Pen color ${c}`"
            @click="drawColor = c"
          />
          <UButton size="xs" color="neutral" variant="ghost" :label="`${drawWidth}px`" @click="drawWidth = drawWidth === 3 ? 6 : drawWidth === 6 ? 12 : 3" />
        </template>

        <template v-else-if="writable">
          <span class="mx-1 h-4 w-px shrink-0 bg-default" />
          <UTooltip text="Add Note">
            <UButton color="neutral" variant="ghost" size="xs" square icon="i-ph-note" aria-label="Add note" @click="createNode({ kind: 'note' })" />
          </UTooltip>
          <UTooltip text="Add Text">
            <UButton color="neutral" variant="ghost" size="xs" square icon="i-ph-text-t" aria-label="Add text" @click="createNode({ kind: 'text' })" />
          </UTooltip>
          <UTooltip text="Add Image">
            <UButton color="neutral" variant="ghost" size="xs" square icon="i-ph-image" aria-label="Add image" @click="mediaPickerOpen = true" />
          </UTooltip>
          <UTooltip text="Add Page, Database, or Task card">
            <UButton color="neutral" variant="ghost" size="xs" square icon="i-ph-cards" aria-label="Add card" @click="entityPickerOpen = true" />
          </UTooltip>
          <UTooltip text="Add Frame">
            <UButton color="neutral" variant="ghost" size="xs" square icon="i-ph-frame-corners" aria-label="Add frame" @click="createNode({ kind: 'frame', content: 'Group', color: 'neutral' })" />
          </UTooltip>
        </template>

        <span class="mx-1 h-4 w-px shrink-0 bg-default" />
        <template v-if="writable">
          <UTooltip text="Undo (⌘Z)">
            <UButton color="neutral" variant="ghost" size="xs" square icon="i-ph-arrow-u-up-left" aria-label="Undo" :disabled="!undoStack.length || historyBusy" @click="runUndo" />
          </UTooltip>
          <UTooltip text="Redo (⇧⌘Z)">
            <UButton color="neutral" variant="ghost" size="xs" square icon="i-ph-arrow-u-up-right" aria-label="Redo" :disabled="!redoStack.length || historyBusy" @click="runRedo" />
          </UTooltip>
          <span class="mx-1 h-4 w-px shrink-0 bg-default" />
        </template>
        <UTooltip v-if="activeCanvas.nodes.some(n => n.meta.desktop || n.kind === 'task' || n.kind === 'database')" text="Open in Desktop">
          <UButton color="neutral" variant="ghost" size="xs" square icon="i-ph-desktop" aria-label="Open in Desktop" :to="{ path: '/desktop', query: { canvas: activeCanvas.id } }" />
        </UTooltip>
        <UTooltip text="Fit to screen">
          <UButton color="neutral" variant="ghost" size="xs" square icon="i-ph-corners-in" aria-label="Fit view" @click="fitView({ padding: 0.2, duration: 250 })" />
        </UTooltip>
        <UTooltip text="Toggle minimap">
          <UButton :color="showMinimap ? 'primary' : 'neutral'" :variant="showMinimap ? 'soft' : 'ghost'" size="xs" square icon="i-ph-map-trifold" aria-label="Minimap" @click="showMinimap = !showMinimap" />
        </UTooltip>
        <UTooltip :text="fullscreen ? 'Exit fullscreen (Esc)' : 'Fullscreen'">
          <UButton :color="fullscreen ? 'primary' : 'neutral'" :variant="fullscreen ? 'soft' : 'ghost'" size="xs" square :icon="fullscreen ? 'i-ph-arrows-in' : 'i-ph-arrows-out'" aria-label="Toggle fullscreen" @click="fullscreen = !fullscreen" />
        </UTooltip>
      </div>
    </div>

    <DataMediaPicker
      v-if="writable"
      v-model:open="mediaPickerOpen"
      :item-id="itemId"
      images-only
      title="Add image to canvas"
      @select="addImageAttachment"
    />

    <UModal v-model:open="entityPickerOpen" title="Add Zugoid card to canvas" description="Place a live page, database view, record or Task right on the board.">
      <template #body>
        <div class="space-y-3">
          <UInput v-model="entityQuery" icon="i-ph-magnifying-glass" placeholder="Search pages, databases, records and Tasks…" autofocus class="w-full" />
          <LayoutSkeleton v-if="entitySearchQ.isFetching.value" variant="nav" :rows="3" />
          <ul v-else-if="entitySearchQ.data.value?.hits.length" class="max-h-72 divide-y divide-default overflow-y-auto">
            <li v-for="hit in entitySearchQ.data.value.hits.filter(h => h.type === 'item' || h.type === 'task' || h.type === 'database')" :key="`${hit.type}:${hit.id}`">
              <button
                type="button"
                class="flex w-full items-center gap-2.5 px-2 py-2.5 text-start text-sm hover:bg-elevated"
                @click="addEntityCard(hit)"
              >
                <UIcon :name="hit.type === 'task' ? 'i-ph-check-square' : hit.type === 'database' ? 'i-ph-table' : 'i-ph-file-text'" class="size-4 text-muted" />
                <span class="min-w-0 flex-1 truncate font-medium text-highlighted">{{ hit.title }}</span>
                <UBadge :label="hit.type" size="xs" color="neutral" variant="subtle" />
              </button>
            </li>
          </ul>
          <p v-else class="py-4 text-center text-xs text-muted">
            {{ debouncedEntityQuery.trim().length < 2 ? 'Type at least 2 characters to search.' : 'No matching pages, databases or Tasks.' }}
          </p>
        </div>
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
  </Teleport>
</template>
