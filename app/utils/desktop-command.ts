import { limit, type Tile } from '~~/shared/desktop'
import type { DesktopCommand } from '~~/shared/desktop-command'

type Choice = { key: string; label: string }
type Frame = Tile & { id: string }
const names: Record<string, string[]> = {
  '/inbox': ['входящие', 'инбокс'], '/channels': ['чат', 'каналы', 'чаты', 'channels'],
  '/projects/board': ['задачи', 'доску задач', 'доска задач', 'таски', 'таск борд'],
  '/projects': ['проекты', 'фабрику', 'фабрика'], '/customers': ['клиенты', 'клиентов'],
  '/agents': ['агенты', 'агентов'], '/saved': ['сохраненное', 'закладки'],
  '/data': ['данные', 'таблицы', 'базу данных'], '/media': ['медиа', 'файлы'],
  '/browser': ['браузер'], '/apps': ['приложения'], '/schedules': ['расписание'],
}
const normalize = (value: string) => value.toLowerCase().replaceAll('ё', 'е').replace(/[^\p{L}\p{N}]+/gu, ' ').trim()

export function spokenTitle(item: Choice, language: 'ru' | 'en') {
  return language === 'ru' ? names[item.key]?.[0] ?? item.label : item.label
}

// Common commands need no model. Resolve every name against the live picker,
// including exact channel, task and app names, or leave it for clarification.
export function simpleCommand(text: string, choices: Choice[], current: number): DesktopCommand | undefined {
  const phrase = normalize(text).replace(/ в (лево|право|верх|низ)$/u, ' в$1').replace(/^(?:zug|зуг|зук|пожалуйста|please) /u, '').replace(/ (?:пожалуйста|please)$/u, '')
  if (/^(?:покажи все(?: окна)?|вписать все|fit(?: all)?|show all(?: windows)?)$/u.test(phrase)) return { action: 'fit' }
  if (/^(?:что открыто|какие окна открыты|list windows|what is open|what s open)$/u.test(phrase)) return { action: 'list' }
  if (/^(?:расставь окна|упорядочи окна|разложи окна|выровняй окна|arrange windows|tidy)(?: по сетке)?$/u.test(phrase)) return { action: 'arrange' }
  if (/^(?:приблизь|увеличь масштаб|zoom in)$/u.test(phrase)) return { action: 'zoomIn' }
  if (/^(?:отдали|уменьши масштаб|zoom out)$/u.test(phrase)) return { action: 'zoomOut' }
  if (/^(?:отмени|отмена|отмени последнее|undo)$/u.test(phrase)) return { action: 'undo' }
  if (/^(?:повтори|верни|redo)$/u.test(phrase)) return { action: 'redo' }
  const find = (name: string) => {
    if (/^(?:его|ее|это окно|это|it|this window)$/u.test(name)) return current
    const channel = /^(?:канал|channel) /u.test(name)
    const title = name.replace(/^(?:канал|channel|окно|window) /u, '')
    const matches = choices.flatMap(({ key, label }, i) =>
      (!channel || key.startsWith('chat/')) && (normalize(label) === title || names[key]?.includes(title)) ? [i] : [])
    return matches.length === 1 ? matches[0]! : -1
  }
  const open = /^(?:открой|покажи|добавь|open|show|add) (.+)$/u.exec(phrase)
  if (open) {
    const name = open[1]!.replace(/^(?:рядом |еще )| (?:рядом|side by side)$/gu, '')
    const pair = /^(.+?) (?:слева|on the left) (?:а |и |and )?(.+?) (?:справа|on the right)$/u.exec(name)
    if (pair) {
      const targets = [find(pair[1]!), find(pair[2]!)]
      if (targets.every(i => i >= 0)) return { action: 'open', targets }
      return
    }
    const one = find(name)
    const targets = one >= 0 ? [one] : name.split(/ (?:и|and) /u.test(name) ? / (?:и|and) /u : / /u).map(find)
    if (targets.length <= 6 && targets.every(i => i >= 0)) return { action: 'open', targets }
    return
  }
  const directions = { left: ['влево', 'налево', 'левее', 'слева'], right: ['вправо', 'направо', 'правее', 'справа'], up: ['вверх', 'выше'], down: ['вниз', 'ниже'] }
  const word = phrase.split(' ').at(-1)!
  for (const direction of Object.keys(directions) as (keyof typeof directions)[]) {
    if (word !== direction && !directions[direction].includes(word)) continue
    const subject = phrase.slice(0, -word.length).trim().replace(/^(?:перемести|сдвинь|передвинь|поставь|move) /u, '')
    if (['холст', 'канвас', 'pan', 'canvas'].includes(subject)) return { action: 'pan', direction }
    const target = subject ? find(subject) : current
    if (target >= 0) return { action: 'move', direction, target }
  }
  const resize = phrase.replace(/^сделай (.+) (больше|меньше)$/u, '$2 $1').replace(/^make (.+) (bigger|smaller)$/u, '$2 $1')
  const verbs = { close: ['закрой', 'close'], focus: ['приблизь', 'focus on', 'focus'], grow: ['увеличь', 'больше', 'bigger', 'grow'], shrink: ['уменьши', 'меньше', 'smaller', 'shrink'] }
  for (const action of Object.keys(verbs) as (keyof typeof verbs)[]) {
    const verb = verbs[action].find(v => resize.startsWith(v + ' '))
    if (!verb) continue
    const target = find(resize.slice(verb.length + 1))
    if (target >= 0) return { action, target }
  }
}

export function openWindows(windows: Frame[], keys: string[]) {
  const distinct = [...new Set(keys)]
  const missing = distinct.filter(key => !windows.some(t => t.key === key))
  if (windows.length + missing.length > limit) return
  const group = distinct.map(key => windows.find(t => t.key === key)
    ?? { id: crypto.randomUUID(), key, w: 720, h: 524, x: 0, y: 0 })
  const targets = group.map(t => t.id)
  if (group.length === 1 && !missing.length) return { next: windows, targets }
  // Position the requested group in spoken order without moving unrelated
  // frames or remounting their embedded pages.
  const rest = windows.filter(t => !targets.includes(t.id))
  let x = rest.length ? Math.max(...rest.map(t => t.x + t.w)) + (group.length > 1 ? 112 : 24) : 0
  const y = rest[0]?.y ?? 0
  const placed = group.map(t => {
    const tile = { ...t, x, y }
    x += tile.w + 24
    return tile
  })
  const next = windows.map(t => placed.find(p => p.id === t.id) ?? t)
  next.push(...placed.filter(t => missing.includes(t.key)))
  return { next, targets }
}

export function changeWindow(tile: Frame, others: Frame[], command: Extract<DesktopCommand, { target: number }>) {
  if (command.action === 'move') {
    const rest = others.filter(t => t.id !== tile.id)
    const { x, y, w, h } = tile
    switch (command.direction) {
      case 'left': return { ...tile, x: Math.min(x - 240, ...rest.map(t => t.x - w - 24)) }
      case 'right': return { ...tile, x: Math.max(x + 240, ...rest.map(t => t.x + t.w + 24)) }
      case 'up': return { ...tile, y: Math.min(y - 180, ...rest.map(t => t.y - h - 24)) }
      case 'down': return { ...tile, y: Math.max(y + 180, ...rest.map(t => t.y + t.h + 24)) }
    }
  }
  const scale = command.action === 'grow' ? 1.25 : .8
  return { ...tile, w: Math.max(330, Math.min(2560, Math.round(tile.w * scale))),
    h: Math.max(250, Math.min(1800, Math.round(tile.h * scale))) }
}
