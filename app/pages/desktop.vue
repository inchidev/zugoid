<script setup lang="ts">
import { useQuery } from '@tanstack/vue-query'
import '@vue-flow/core/dist/style.css'
import '@vue-flow/core/dist/theme-default.css'
import '@vue-flow/minimap/dist/style.css'
import '@vue-flow/node-resizer/dist/style.css'
import { VueFlow, useVueFlow, type ViewportTransform, type Node } from '@vue-flow/core'
import { Background } from '@vue-flow/background'
import { simpleCommand, openWindows, changeWindow, spokenTitle } from '~/utils/desktop-command'
import { parseCommand, type DesktopCommand } from '~~/shared/desktop-command'
import { desktopAgentDockKey } from '~/composables/useRightPanelContext'
import { MiniMap } from '@vue-flow/minimap'
import { NodeResizer } from '@vue-flow/node-resizer'
import { useEventListener } from '@vueuse/core'
import type { GadgetListDTO } from '~~/shared/gadgets'
import type { CanvasDTO, DataResourcesDTO, TaskBoardDTO } from '~~/shared/types'
import { appPath, channelPath, databasePath } from '~~/shared/paths'
import { Permission } from '~~/shared/permissions'
import { arrange, canvasFrames, layout, limit, openCanvas, openLayout, shareLayout, type Layout, type Tile, type Tool } from '~~/shared/desktop'

definePageMeta({ layout: 'server', middleware: ['auth'], browserTitle: 'Desktop' })
const session = useSessionStore()
const { serverId } = useServer()
const { activeSpace } = useSpaces(serverId)
const { views, channels, can } = useServerSectionViews(serverId)
const { api } = useApi()
const scope = computed(() => serverId.value && session.user?.id && activeSpace.value?.id
  ? ['desktop', serverId.value, session.user.id, activeSpace.value.id].join(':') : '')
const visible = (key: string) => views.value.some(item => item.path === key)
function catalog<T>(section: string, path: string) {
  return useQuery({
    queryKey: computed(() => ['desktop', scope.value, path]),
    queryFn: () => api<T>('/api/servers/' + serverId.value + '/' + path),
    enabled: computed(() => !!scope.value && visible(section)), retry: false,
  })
}
const apps = catalog<GadgetListDTO>('/apps', 'gadgets')
const boards = catalog<{ boards: TaskBoardDTO[] }>('/projects/board', 'boards')
const resources = catalog<DataResourcesDTO>('/data', 'data-resources')
const tools = computed<Tool[]>(() => [
  ...views.value.map(v => ({ ...v, key: v.path, detail: v.count ? v.count + ' unread' : v.dot ? 'Unread' : 'Section' })),
  ...(visible('/apps') && !apps.isError.value ? apps.data.value?.gadgets ?? [] : []).map(g => ({
    key: 'app/' + g.id, label: g.name, icon: 'i-ph-puzzle-piece', to: appPath(g.id), detail: g.publishedVersion ? 'v' + g.publishedVersion : 'Draft',
  })),
  ...(visible('/channels') ? channels.value : []).map(c => ({
    key: 'chat/' + c.id, label: c.name, icon: 'i-ph-hash', to: channelPath(c), detail: c.unread ? 'Unread' : 'Channel',
  })),
  ...(visible('/projects/board') && !boards.isError.value ? boards.data.value?.boards ?? [] : []).flatMap(b => b.tasks.map(t => ({
    key: 'task/' + t.id, label: t.title, icon: 'i-ph-check-square', to: '/tasks/' + encodeURIComponent(t.id), detail: b.name + ' · ' + t.status,
  }))),
  ...(visible('/data') && !resources.isError.value ? resources.data.value?.databases ?? [] : []).flatMap(d => d.views.map(v => ({
    key: 'view/' + v.id, label: d.name + ' / ' + v.name, icon: 'i-ph-table', to: databasePath(d.id, false, v.id), detail: d.itemCount + ' rows',
  }))),
])
const byKey = computed(() => new Map(tools.value.map(t => [t.key, t])))
const route = useRoute()
const canvasId = computed(() => typeof route.query.canvas === 'string' && /^[a-f0-9-]{36}$/.test(route.query.canvas) ? route.query.canvas : '')
const shared = computed(() => Boolean(canvasId.value) || route.hash.startsWith('#layout-'))
const savingCanvas = ref(false)
const title = ref('')
const endpoint = computed(() => '/api/servers/' + serverId.value + '/desktop')
const source = useQuery({
  queryKey: computed(() => ['desktop-canvas', scope.value, canvasId.value]),
  queryFn: () => api<{ canvas: CanvasDTO }>('/api/items/' + canvasId.value + '/canvas'),
  enabled: computed(() => !!scope.value && !!canvasId.value && visible('/data')), retry: false,
})
async function publishCanvas() {
  if (pending.value || !title.value.trim()) return
  pending.value = true
  try {
    const frames = await canvasFrames(serverId.value, shown.value)
    const { id } = await api<{ id: string }>(endpoint.value + '-canvas', {
      method: 'POST', body: { title: title.value, frames },
    })
    savingCanvas.value = false
    await navigateTo('/items/' + id)
  } catch (err) { warning.value = errorMessage(err) }
  finally { pending.value = false }
}
const flowId = 'zugoid-desktop'
const flow = useVueFlow(flowId)
const { viewport, getSelectedNodes, fitView, setViewport, zoomIn, zoomOut, zoomTo } = flow
const mode = ref<'pan' | 'select'>('pan')
const minimap = ref(true)
const snap = ref(false)
const scrollPan = ref(false)
const shortcuts = ref(false)
const surface = useTemplateRef('surface')
const picker = ref(false)
const search = ref('')
const goal = ref('')
const pending = ref(false)
const warning = ref('')
const copied = ref(false)
const results = computed(() => tools.value.filter(t => t.label.toLowerCase().includes(search.value.toLowerCase())).slice(0, 60))
const nested = isDesktopWindow()
const agentDock = inject(desktopAgentDockKey)
const locked = ref(false)
const ui = useUiStore()
const isMobile = useIsMobile()
const agentOpen = computed(() => ui.globalRightPanelTab === 'agent'
  && (isMobile.value ? ui.mobilePane === 'assistant' : ui.globalRightPanelOpen))
function toggleAgent() {
  if (!isMobile.value) return ui.toggleGlobalRightPanel('agent')
  ui.mobilePane = agentOpen.value ? 'chat' : 'assistant'
  ui.globalRightPanelTab = 'agent'
}
type WindowTile = Tile & { id: string }
const windows = ref<WindowTile[]>([])
const ready = ref(false)
const ids = (tiles: Tile[]) => tiles.map(t => ({ ...t, id: crypto.randomUUID() }))
const shown = computed(() => windows.value.filter(t => byKey.value.has(t.key)))
const nodes = computed<Node<Tool>[]>(() => shown.value.map(t => ({
  id: t.id, type: 'window', data: byKey.value.get(t.key)!,
  position: { x: t.x, y: t.y }, style: { width: t.w + 'px', height: t.h + 'px' },
  dragHandle: '.window-handle', connectable: false,
})))
const past = shallowRef<WindowTile[][]>([])
const future = shallowRef<WindowTile[][]>([])
type Personal = { revision: string | null; layout: Layout | null }
function synchronizer(current: Personal) {
  let busy = false
  let blocked = false
  let next: Layout | undefined
  const url = endpoint.value
  const seq = sequence
  return async (value: Layout) => {
    next = value
    if (busy || blocked || seq !== sequence) return
    busy = true
    try {
      while (next && seq === sequence) {
        const body = { revision: current.revision, layout: next }
        next = undefined
        if (JSON.stringify(body.layout) === JSON.stringify(current.layout)) continue
        const result = await api<{ revision: string }>(url, { method: 'PUT', body, keepalive: true })
        current = { revision: result.revision, layout: body.layout }
      }
    } catch (error) {
      blocked = true
      if (seq === sequence) warning.value = 'Layout not saved. ' + errorMessage(error)
    } finally { busy = false }
  }
}
let sync: ReturnType<typeof synchronizer> | undefined
function save() {
  if (!ready.value || !scope.value || shared.value || !sync) return
  const tiles = windows.value.map(({ key, x, y, w, h }) => ({ key, x, y, w, h }))
  const value = layout.safeParse({ tiles, ...flow.getViewport() })
  if (value.success) void sync(value.data)
  else warning.value = 'Move the windows closer to save this layout.'
}
// Vue Flow emits viewport-change-end for pointer input only. Also persist
// the final transform after fitting windows, keyboard and MiniMap navigation.
watch(() => [viewport.value.x, viewport.value.y, viewport.value.zoom], (_, __, cleanup) => {
  if (!ready.value || !sync || shared.value) return
  const current = sync
  const timer = setTimeout(() => { if (sync === current) save() }, 200)
  cleanup(() => clearTimeout(timer))
})
// Preserve the visible horizontal range when the side panel takes or returns space.
watch(() => flow.dimensions.value.width, (width, previous) => {
  if (!ready.value || !previous || !width) return
  const { x, y, zoom } = viewport.value
  const nextZoom = Math.min(3, Math.max(.1, zoom * width / previous))
  const scale = nextZoom / zoom
  const centerY = flow.dimensions.value.height / 2
  void setViewport({
    x: width / 2 + (x - previous / 2) * scale,
    y: centerY + (y - centerY) * scale,
    zoom: nextZoom,
  })
})
function commit(next: WindowTile[]) {
  past.value = [...past.value.slice(-49), windows.value]
  future.value = []
  windows.value = next
  save()
}
function undo(redo = false) {
  const [from, to] = redo ? [future, past] : [past, future]
  const previous = from.value.at(-1)
  if (!previous) return
  to.value = [...to.value, windows.value]
  from.value = from.value.slice(0, -1)
  windows.value = previous
  save()
}
function update(items: { id: string; position: { x: number; y: number }; w?: number; h?: number }[]) {
  commit(windows.value.map(t => {
    const moved = items.find(n => n.id === t.id)
    if (!moved) return t
    return { ...t, x: Math.round(moved.position.x), y: Math.round(moved.position.y),
      w: Math.round(moved.w ?? t.w), h: Math.round(moved.h ?? t.h) }
  }))
}
function resize(id: string, p: { x: number; y: number; width: number; height: number }) {
  update([{ id, position: p, w: p.width, h: p.height }])
}
function selected() { return getSelectedNodes.value.map(n => n.id) }
function close(targets: string[]) {
  if (targets.length) commit(windows.value.filter(t => !targets.includes(t.id)))
}
function duplicate() {
  const chosen = selected()
  const copy = shown.value.filter(t => chosen.includes(t.id))
  if (!copy.length || windows.value.length + copy.length > limit) return
  commit([...windows.value, ...ids(copy.map(t => ({ ...t, x: t.x + 42, y: t.y + 42 })))])
}
function fit(targets?: string[]) {
  return fitView({ nodes: targets?.length ? targets : undefined, padding: .08, minZoom: targets?.length === 1 ? .45 : .1, maxZoom: 1, duration: 180 })
}
let fitting: string[] | undefined
function fitLater(targets: string[] = []) {
  fitting = targets
  nextTick(() => {
    if (fitting === targets && flow.getNodes.value.length && flow.getNodes.value.every(n => n.dimensions.width)) {
      fitting = undefined
      void fit(targets)
    }
  })
}
function initialize() {
  if (fitting) { void fit(fitting); fitting = undefined }
}
function replace(keys: string[]) {
  commit(ids(arrange(keys).tiles))
  fitLater()
}
function tidy() {
  const grid = arrange(shown.value.map(t => t.key)).tiles
  let index = 0
  commit(windows.value.map(t => byKey.value.has(t.key) ? { ...t, ...grid[index++]! } : t))
  fitLater()
}
function add(key: string) {
  if (windows.value.length >= limit || !surface.value) return
  const box = surface.value.getBoundingClientRect()
  const center = flow.screenToFlowCoordinate({ x: box.left + box.width / 2, y: box.top + box.height / 2 })
  const w = Math.max(330, Math.min(840, box.width - 32))
  const h = Math.max(250, Math.min(640, box.height - 32))
  const id = crypto.randomUUID()
  commit([...windows.value, { id, key, w, h, x: center.x - w / 2 + 28, y: center.y - h / 2 + 28 }])
  picker.value = false
  fitLater([id])
}
let sequence = 0
let savedViewport: ViewportTransform | undefined
function restoreViewport() { if (savedViewport) void setViewport(savedViewport) }
watch([scope, canvasId, () => source.data.value, () => route.hash, () => shared.value ? tools.value.map(t => t.key).join('|') : ''], async () => {
  const seq = ++sequence
  ready.value = false
  sync = undefined
  savedViewport = undefined
  windows.value = []
  past.value = future.value = []
  if (!import.meta.client || !scope.value || nested) return
  try {
    if (shared.value) {
      const tiles = canvasId.value
        ? await openCanvas(serverId.value, source.data.value?.canvas.nodes ?? [], tools.value)
        : await openLayout(serverId.value, route.hash.slice(8), tools.value)
      if (seq !== sequence) return
      windows.value = ids(tiles)
    } else {
      const current = await api<Personal>(endpoint.value)
      if (seq !== sequence) return
      sync = synchronizer(current)
      const saved = current.layout
      const { tiles, ...position } = saved ? layout.parse(saved) : arrange(['/inbox', '/channels'])
      if (saved) savedViewport = position
      windows.value = ids(tiles)
    }
  } catch { warning.value = 'Could not open this layout.' }
  if (seq !== sequence) return
  ready.value = true
  if (!savedViewport) fitLater()
}, { immediate: true })

const voice = ref(false)
const voiceAvailable = computed(() => ready.value && visible('/agents') && can(Permission.useAgents))
let lastWindow = ''
let history: { prompt: string; reply: string }[] = []
watch([scope, ready, voiceAvailable, picker, savingCanvas, shortcuts, agentOpen], () => { voice.value = false }, { flush: 'sync' })
watch(voice, () => { lastWindow = ''; history = [] }, { flush: 'sync' })

async function respond(prompt: string, language: 'ru' | 'en', signal: AbortSignal) {
  if (/^(?:зуг[ ,]+)?(?:помощь|что ты умеешь|help|what can you do)[?.!]*$/iu.test(prompt)) {
    return language === 'ru' ? 'Я могу открыть и переместить окна, изменить масштаб или разложить окна по сетке. Скажи «Открой задачи и чат».'
      : 'I can open, move or arrange windows and zoom the canvas. Try “Open Tasks and Chat”.'
  }
  const before = windows.value
  const seq = sequence
  const focused = shown.value.find(t => t.id === lastWindow) ?? shown.value.find(t => t.id === selected()[0])
    ?? (shown.value.length === 1 ? shown.value[0] : undefined)
  const open = shown.value.map(t => t.key)
  // Keep open windows first, then prioritize matches in a large catalog.
  const words = prompt.toLowerCase().split(/\s+/u).filter(w => w.length > 2)
  const matching = tools.value.filter(t => words.some(w => t.label.toLowerCase().includes(w)))
  const keys = [...new Set([...open, ...matching.map(t => t.key), ...byKey.value.keys()])]
  const choices = keys.map(key => byKey.value.get(key)!)
  const current = focused ? keys.indexOf(focused.key) : -1
  let command = simpleCommand(prompt, choices, current)
  if (!command) {
    const names = choices.slice(0, 60).map(t => t.label.slice(0, 120))
    const result = await api<unknown>(endpoint.value, {
      method: 'POST', signal, body: {
        mode: 'command', choices: names, open: open.map(key => keys.indexOf(key)),
        current: current < 0 ? null : current, language, prompt, previous: history,
      },
    })
    command = parseCommand(result, names.length)
  }
  if (signal.aborted || !voice.value || !voiceAvailable.value || seq !== sequence || windows.value !== before
    || document.hidden || choices.some(t => byKey.value.get(t.key)?.label !== t.label)) {
    return language === 'ru' ? 'Рабочий стол изменился. Повтори команду.' : 'Desktop changed. Please repeat that.'
  }
  const reply = execute(command, choices, focused, language)
  history = [...history.slice(-2), { prompt: prompt.slice(0, 500), reply: reply.slice(0, 400) }]
  return reply
}

function execute(command: DesktopCommand, choices: Tool[], focused: WindowTile | undefined, language: 'ru' | 'en') {
  const say = (ru: string, en: string) => language === 'ru' ? ru : en
  const titles = (items: Tool[]) => new Intl.ListFormat(language).format(items.map(t => spokenTitle(t, language))).slice(0, 300)
  const action = command.action
  const done = say('Готово.', 'Done.')
  const empty = say('Нет открытых окон.', 'No windows are open.')
  if (action === 'answer') return command.reply
  if (action === 'list') return titles(shown.value.map(t => byKey.value.get(t.key)!)) || empty
  if (action === 'zoomIn' || action === 'zoomOut') {
    if (action === 'zoomIn') void zoomIn()
    else void zoomOut()
    return done
  }
  if (action === 'fit') {
    if (!shown.value.length) return empty
    fitLater()
    return done
  }
  if (action === 'pan') {
    const { x, y, zoom } = viewport.value
    const dx = command.direction === 'left' ? 240 : command.direction === 'right' ? -240 : 0
    const dy = command.direction === 'up' ? 180 : command.direction === 'down' ? -180 : 0
    void setViewport({ x: x + dx, y: y + dy, zoom })
    return done
  }
  if (locked.value && action !== 'focus') return say('Окна заблокированы.', 'Windows are locked.')
  if (action === 'undo' || action === 'redo') {
    if (!(action === 'undo' ? past : future).value.length) return say('Нет изменений.', 'No changes.')
    undo(action === 'redo')
    fitLater()
    return done
  }
  if (action === 'arrange') {
    if (!shown.value.length) return empty
    tidy()
    return done
  }
  const outside = say('Не хватает места. Сдвинь окна ближе к центру.', 'Move the windows closer to the center.')
  if (action === 'open') {
    const items = command.targets.map(i => choices[i]!)
    const result = openWindows(windows.value, items.map(t => t.key))
    if (!result) return say('На столе помещается до 12 окон.', 'Desktop fits up to 12 windows.')
    if (result.next.some(t => Math.abs(t.x) > 1e6)) return outside
    if (result.next.some((t, i) => t.x !== windows.value[i]?.x || t.y !== windows.value[i]?.y)) commit(result.next)
    lastWindow = result.targets.at(-1)!
    fitLater(result.targets)
    return say('Вот ', 'Showing ') + titles(items) + '.'
  }
  if ('target' in command) {
    const item = choices[command.target]!
    const matches = shown.value.filter(t => t.key === item.key)
    const target = matches.length === 1 ? matches[0] : matches.find(t => t.id === focused?.id)
    if (!matches.length) return say('Это окно не открыто.', 'That window is closed.')
    if (!target) return say('Выбери одно из этих окон.', 'Select one of those windows.')
    lastWindow = target.id
    if (command.action === 'close') {
      close([target.id])
      fitLater()
      return say('Окно закрыто.', 'Closed ' + item.label.slice(0, 300))
    }
    if (command.action === 'focus') fitLater([target.id])
    else {
      const changed = changeWindow(target, shown.value, command)
      if (Math.abs(changed.x) > 1e6 || Math.abs(changed.y) > 1e6) return outside
      commit(windows.value.map(t => t.id === target.id ? changed : t))
      if (action === 'move') fitLater()
    }
  }
  return done
}

function keydown(event: KeyboardEvent) {
  if (voice.value && event.key === 'Escape') return
  if (savingCanvas.value || picker.value || shortcuts.value || event.defaultPrevented || !ready.value) return
  const target = event.target as HTMLElement
  if (target.closest('input, textarea, select, [contenteditable=true], [role=dialog], [role=menu]')) return
  if (target.closest('button, a') && ['Enter', ' '].includes(event.key)) return
  const mod = event.ctrlKey || event.metaKey
  const key = event.key.toLowerCase()
  if (mod && key === 'z') undo(event.shiftKey)
  else if (mod && key === 'y') undo(true)
  else if (mod && key === 'd') duplicate()
  else if (mod && key === 'a') {
    flow.addSelectedNodes(flow.getNodes.value)
  }
  else if (mod || event.altKey) return
  else if (key === 'v') mode.value = 'select'
  else if (key === 'h') mode.value = 'pan'
  else if (key === 'm') minimap.value = !minimap.value
  else if (key === 'g') snap.value = !snap.value
  else if (key === 'a') picker.value = true
  else if (key === '?' || event.code === 'Slash') shortcuts.value = true
  else if (key === 'escape') flow.removeSelectedElements()
  else if (key === 'delete' || key === 'backspace') close(selected())
  else if (key === '0') void zoomTo(1)
  else if (key === '1' || key === 'f') void fit()
  else if (key === '2' || key === 'enter') void fit(selected())
  else if (key === '+' || key === '=') void zoomIn()
  else if (key === '-') void zoomOut()
  else if (['arrowup', 'arrowdown', 'arrowleft', 'arrowright'].includes(key)) {
    const step = event.shiftKey ? 80 : 16
    const dx = key === 'arrowleft' ? -step : key === 'arrowright' ? step : 0
    const dy = key === 'arrowup' ? -step : key === 'arrowdown' ? step : 0
    if (selected().length && !locked.value) update(getSelectedNodes.value.map(n => ({ id: n.id, position: { x: n.position.x + dx, y: n.position.y + dy } })))
    else void setViewport({ ...viewport.value, x: viewport.value.x - dx, y: viewport.value.y - dy })
  }
  else return
  event.preventDefault()
  event.stopPropagation()
}
useEventListener('keydown', keydown, { capture: true })
const keys = [
  ['Add a window', 'A'], ['Select / pan', 'V / H'], ['Temporary pan', 'Space + drag'],
  ['Select several', 'Shift + drag'], ['Select all', '⌘ / Ctrl A'], ['Clear selection', 'Esc'],
  ['Zoom', '+ / −'], ['Actual size', '0'], ['Fit all / selection', '1 / 2'], ['Move windows or pan', 'Arrows'],
  ['Move faster', 'Shift + arrows'], ['MiniMap / snap to grid', 'M / G'], ['Duplicate', '⌘ / Ctrl D'],
  ['Close selected', 'Delete'], ['Undo / redo', '⌘ / Ctrl Z / ⇧ Z'], ['Shortcuts', '?'],
]
function toggleRail() {
  if (isMobile.value) ui.mobilePane = 'channels'
  else ui.desktopRailOpen = !ui.desktopRailOpen
}
const compactTools = computed(() => flow.dimensions.value.width < 650)
const editingTools = computed(() => [
  { label: 'Undo', icon: 'i-ph-arrow-u-up-left', disabled: !past.value.length, onSelect: () => undo() },
  { label: 'Redo', icon: 'i-ph-arrow-u-up-right', disabled: !future.value.length, onSelect: () => undo(true) },
  { label: 'Arrange windows', icon: 'i-ph-squares-four', onSelect: tidy },
  { label: 'Snap to grid', icon: 'i-ph-grid-four', active: snap.value, onSelect: () => { snap.value = !snap.value } },
  { label: 'Pan with scroll', icon: 'i-ph-arrows-out', active: scrollPan.value, onSelect: () => { scrollPan.value = !scrollPan.value } },
])
const viewTools = computed(() => [
  { label: 'MiniMap', icon: 'i-ph-map-trifold', active: minimap.value, onSelect: () => { minimap.value = !minimap.value } },
  { label: 'Lock windows', icon: locked.value ? 'i-ph-lock' : 'i-ph-lock-open', active: locked.value, onSelect: () => { locked.value = !locked.value } },
])
const moreActions = computed(() => [
  ...(compactTools.value ? [...editingTools.value, ...viewTools.value] : []),
  ...(can(Permission.manageDatabases) && can(Permission.writeData) ? [{
    label: 'Save as Canvas', icon: 'i-ph-frame-corners', disabled: !shown.value.length,
    onSelect: () => { savingCanvas.value = true },
  }] : []),
  { label: 'Copy layout link', icon: 'i-ph-link', disabled: !shown.value.length, onSelect: () => { void share() } },
  { label: 'Shortcuts', icon: 'i-ph-info', onSelect: () => { shortcuts.value = true } },
])
async function share() {
  try {
    const link = new URL('/desktop', location.origin)
    link.hash = 'layout-' + await shareLayout(serverId.value, shown.value)
    await navigator.clipboard.writeText(link.href)
    copied.value = true
    setTimeout(() => { copied.value = false }, 2500)
  } catch { warning.value = 'Could not copy the link.' }
}
async function ask() {
  const choices = results.value
  if (pending.value || !goal.value.trim() || !choices.length) return
  pending.value = true
  warning.value = ''
  try {
    const { indexes } = await api<{ indexes: number[] }>('/api/servers/' + serverId.value + '/desktop', {
      method: 'POST', body: { prompt: goal.value, choices: choices.map(t => t.label.slice(0, 120)) },
    })
    replace(indexes.map(i => choices[i]!.key))
    picker.value = false
  } catch (err) { warning.value = errorMessage(err) }
  finally { pending.value = false }
}
</script>

<template>
  <UButton v-if="nested" to="/desktop" target="_blank" label="Open Desktop" />
  <main v-else class="relative flex min-h-0 min-w-0 flex-1 flex-col">
    <h1 class="sr-only">{{ shared ? 'Shared Desktop' : 'Desktop' }}</h1>
    <UAlert v-if="warning && !picker" :title="warning" color="warning" close @update:open="warning = ''" />
    <div ref="surface" class="relative min-h-0 flex-1 overflow-hidden bg-muted @container">
      <VueFlow
        v-if="ready" :id="flowId" :nodes="nodes" :min-zoom=".1" :max-zoom="3" :nodes-connectable="false"
        :nodes-draggable="!locked" :elements-selectable="!locked"
        :pan-on-drag="mode === 'pan' ? true : [1, 2]" :selection-on-drag="mode === 'select'"
        :snap-to-grid="snap" :snap-grid="[16, 16]" :pan-on-scroll="scrollPan" :zoom-on-scroll="!scrollPan"
        :zoom-on-pinch="true" :zoom-on-double-click="false" :delete-key-code="null" :disable-keyboard-a11y="true"
        :default-viewport="savedViewport" class="desktop-flow size-full" @node-click="lastWindow = $event.node.id" @pane-ready="restoreViewport" @nodes-initialized="initialize"
        @node-drag-stop="update($event.nodes)" @viewport-change-end="save" @pane-dbl-click="picker = true">
        <Background pattern-color="var(--ui-border)" :gap="20" :size="1" />
        <MiniMap v-if="minimap" position="top-right" class="mt-[max(1rem,var(--df-safe-area-top))]!" :width="isMobile ? 96 : 152" :height="isMobile ? 68 : 104" pannable zoomable />
        <template #node-window="{ id, data, selected: active, dragging }">
          <NodeResizer :is-visible="active && !locked" :min-width="330" :max-width="2560" :min-height="250" :max-height="1800" @resize-end="resize(id, $event.params)" />
          <section class="flex size-full flex-col overflow-hidden rounded-sm bg-default shadow-lg" :class="{ 'ring-2 ring-primary': active }">
            <header class="window-handle flex cursor-move items-center gap-1 bg-elevated/45 p-1 select-none" @dblclick="fit([id])">
              <UIcon :name="data.icon" class="ml-3 shrink-0 text-primary" />
              <strong class="min-w-0 flex-1 truncate px-2 py-2">{{ data.label }}</strong>
              <UButton class="nodrag" variant="ghost" color="neutral" icon="i-ph-corners-out" aria-label="Focus" @click="fit([id])" />
              <UButton class="nodrag" variant="ghost" color="neutral" icon="i-ph-arrow-up-right" aria-label="Open" :to="data.to" />
              <UButton class="nodrag" variant="ghost" color="neutral" icon="i-ph-x" aria-label="Close" @click="close([id])" />
            </header>
            <button v-if="viewport.zoom < .45" class="nodrag flex flex-1 flex-col items-center justify-center gap-4" @click="fit([id])">
              <UIcon :name="data.icon" class="size-16 text-primary" />
              <strong class="line-clamp-2 text-4xl">{{ data.label }}</strong><span class="text-2xl text-muted">{{ data.detail }}</span>
            </button>
            <iframe
              v-show="viewport.zoom >= .45" :src="data.to" :title="data.label" class="nodrag nopan nowheel min-h-0 w-full flex-1 border-0"
              :class="{ 'pointer-events-none': dragging || flow.nodesSelectionActive.value }" referrerpolicy="no-referrer" />
          </section>
        </template>
      </VueFlow>
      <div class="pointer-events-none absolute inset-0 z-10 flex flex-col justify-end">
        <LayoutDesktopZug v-if="visible('/agents')" :open="agentOpen" :minimap="minimap" :voice-available="voiceAvailable" :voice="voice" @voice="voice = !voice" @toggle="toggleAgent" />
        <UButton v-if="shared" to="/desktop" icon="i-ph-arrow-left" class="pointer-events-auto mb-2 self-center" color="neutral" variant="subtle" label="My Desktop" />
        <div class="desktop-footer flex flex-col items-center gap-2 px-2 pb-2 md:px-4 md:pb-[var(--df-desktop-footer-gap)]">
          <LayoutDesktopVoice v-if="voice" class="desktop-agent" :respond="respond" @close="voice = false" />
          <div v-if="visible('/agents')" v-show="!voice" ref="agentDock" class="desktop-agent pointer-events-auto w-full max-w-xl empty:hidden" />
          <div class="desktop-tools pointer-events-auto flex max-w-full items-end justify-between gap-2 overflow-x-auto [scrollbar-width:none]" role="group" aria-label="Canvas controls">
            <div class="flex shrink-0 items-center gap-0.5 rounded-lg bg-default p-1 shadow-lg">
              <UButton
                color="neutral" :variant="!isMobile && ui.desktopRailOpen ? 'soft' : 'ghost'"
                icon="i-ph-sidebar-simple" aria-label="Toggle sidebar" title="Toggle sidebar" aria-controls="channel-navigation"
                :aria-expanded="isMobile ? ui.mobilePane === 'channels' : ui.desktopRailOpen"
                @click="toggleRail"
              />
              <UButton icon="i-ph-plus" :label="compactTools ? undefined : 'Add'" aria-label="Add" title="Add (A)" @click="picker = true" />
              <UButton color="neutral" :variant="mode === 'select' ? 'soft' : 'ghost'" icon="i-ph-cursor" title="Select (V)" aria-label="Select" @click="mode = 'select'" />
              <UButton color="neutral" :variant="mode === 'pan' ? 'soft' : 'ghost'" icon="i-ph-hand" title="Pan (H)" aria-label="Pan" @click="mode = 'pan'" />
              <template v-if="!compactTools">
                <span class="mx-1 h-4 w-px bg-muted" />
                <UButton
                  v-for="tool in editingTools" :key="tool.label" color="neutral" :icon="tool.icon"
                  :variant="tool.active ? 'soft' : 'ghost'" :disabled="tool.disabled" :aria-pressed="tool.active"
                  :title="tool.label" :aria-label="tool.label" @click="tool.onSelect"
                />
              </template>
            </div>
            <div class="flex shrink-0 items-center gap-0.5 rounded-lg bg-default p-1 shadow-lg">
              <template v-if="!compactTools">
                <UButton
                  v-for="tool in viewTools" :key="tool.label" color="neutral" :icon="tool.icon"
                  :variant="tool.active ? 'soft' : 'ghost'" :aria-pressed="tool.active"
                  :title="tool.label" :aria-label="tool.label" @click="tool.onSelect"
                />
                <span class="mx-1 h-4 w-px bg-muted" />
              </template>
              <UButton color="neutral" variant="ghost" icon="i-ph-minus" :disabled="viewport.zoom <= .1" aria-label="Zoom out" title="Zoom out (−)" @click="zoomOut()" />
              <UButton color="neutral" variant="ghost" class="w-14 justify-center tabular-nums" :label="Math.round(viewport.zoom * 100) + '%'" aria-label="Fit all" title="Fit all (1)" @click="fit()" />
              <UButton color="neutral" variant="ghost" icon="i-ph-plus" :disabled="viewport.zoom >= 3" aria-label="Zoom in" title="Zoom in (+)" @click="zoomIn()" />
              <UDropdownMenu :items="moreActions" :content="{ side: 'top', align: 'end' }">
                <UButton color="neutral" variant="ghost" :icon="copied ? 'i-ph-check' : 'i-ph-dots-three'" aria-label="Desktop menu" title="Desktop menu" />
              </UDropdownMenu>
            </div>
          </div>
        </div>
      </div>
      <div v-if="ready && !shown.length" class="absolute inset-0 m-auto flex size-fit flex-col items-center gap-3">
        <UIcon name="i-ph-desktop" class="size-12 text-dimmed" />
        <p class="text-muted">{{ shared ? 'No matching windows in this Space' : 'Your Desktop is empty' }}</p>
        <UButton variant="soft" label="Choose windows" @click="picker = true" />
      </div>
    </div>
    <UModal v-model:open="savingCanvas" title="Save as Canvas" description="People with Data access in this Space can see the frame positions. Each person opens the windows they can access.">
      <template #body>
        <form class="flex gap-2" @submit.prevent="publishCanvas">
          <UInput v-model="title" class="flex-1" autofocus placeholder="Canvas name" :maxlength="120" />
          <UButton type="submit" label="Save" :loading="pending" :disabled="!title.trim()" />
        </form>
        <UAlert v-if="warning" :title="warning" color="warning" />
      </template>
    </UModal>
    <UModal v-model:open="shortcuts" title="Desktop shortcuts" description="Use these on the desktop, outside app windows.">
      <template #body>
        <dl class="space-y-2">
          <div v-for="[label, key] in keys" :key="label" class="flex items-center justify-between">
            <dt>{{ label }}</dt><dd><UKbd>{{ key }}</UKbd></dd>
          </div>
        </dl>
      </template>
    </UModal>
    <UModal v-model:open="picker" title="Add a window" description="Each window uses your access in this Space.">
      <template #body>
        <UInput v-model="search" autofocus placeholder="Search apps, tasks, channels and views" class="mb-3 w-full" icon="i-ph-magnifying-glass" />
        <div class="max-h-[40dvh] overflow-auto">
          <UButton v-for="tool in results" :key="tool.key" :icon="tool.icon" :disabled="windows.length >= limit" variant="ghost" color="neutral" class="w-full" @click="add(tool.key)">
            <span class="truncate">{{ tool.label }}</span><span class="ml-auto truncate text-xs text-muted">{{ tool.detail }}</span>
          </UButton>
        </div>
        <p v-if="windows.length >= limit" class="text-sm text-muted">Close a window to add another one.</p>
        <form v-if="can(Permission.useAgents)" class="mt-4 space-y-2 border-t border-default pt-4" @submit.prevent="ask">
          <p class="text-sm text-muted">Zug uses your prompt and the names above to replace your layout.</p>
          <UInput v-model="goal" class="w-full" :maxlength="500" placeholder="What are you working on?" />
          <UButton icon="i-ph-sparkle" type="submit" label="Arrange with Zug" :loading="pending" :disabled="!goal.trim() || !results.length" />
          <UAlert v-if="warning" color="warning" :title="warning" />
        </form>
      </template>
    </UModal>
  </main>
</template>

<style scoped>
.desktop-flow :deep(.vue-flow__minimap) { border: 0; border-radius: .5rem; }
@container (min-width: 1100px) {
  .desktop-footer {
    display: grid;
    grid-template-columns: 1fr minmax(20rem, 1.5fr) 1fr;
    align-items: end;
  }
  .desktop-agent { grid-area: 1 / 2; justify-self: center; }
  .desktop-tools { display: contents; }
  .desktop-tools > :first-child { grid-area: 1 / 1; justify-self: start; }
  .desktop-tools > :last-child { grid-area: 1 / 3; justify-self: end; }
}
</style>
