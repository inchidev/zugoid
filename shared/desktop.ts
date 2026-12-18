import { z } from 'zod'
import type { CanvasNodeDTO } from './types'

export const limit = 12
export type Tool = { key: string; label: string; icon: string; to: string; detail?: string }
const coord = z.number().finite().min(-1000000).max(1000000)
const tile = z.object({
  key: z.string().min(1).max(160), x: coord, y: coord,
  w: z.number().min(330).max(2560), h: z.number().min(250).max(1800),
}).strict()
export const layout = z.object({
  tiles: z.array(tile).max(limit), x: coord, y: coord, zoom: z.number().min(0.1).max(3),
}).strict()
export type Layout = z.infer<typeof layout>
export type Tile = Layout['tiles'][number]

export function arrange(keys: string[]): Layout {
  const columns = Math.ceil(Math.sqrt(keys.length))
  return { x: 24, y: 24, zoom: 1, tiles: keys.slice(0, limit).map((key, i) => ({
    key, x: i % columns * 744, y: Math.floor(i / columns) * 548, w: 720, h: 524,
  })) }
}

// Links have no names, URLs, raw resource IDs, or credentials. Reconstruct paths
// exclusively from the recipient's current authorized catalog on this Server.
async function fingerprint(salt: string, key: string) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(salt + ':' + key))
  return btoa(String.fromCharCode(...new Uint8Array(hash).slice(0, 16)))
}
export const canvasLayout = z.object({
  salt: z.string().uuid(),
  items: z.array(tile.extend({ key: z.string().regex(/^[a-zA-Z0-9+/]{22}==$/u) })).min(1).max(limit),
}).strict()
export type CanvasLayout = z.infer<typeof canvasLayout>
export async function canvasFrames(server: string, tiles: Tile[]) {
  const salt = crypto.randomUUID()
  const items = await Promise.all(tiles.map(async ({ x, y, w, h, key }) => ({ x, y, w, h, key: await fingerprint(server + salt, key) })))
  return canvasLayout.parse({ salt, items })
}
export async function shareLayout(server: string, tiles: Tile[]) {
  return btoa(JSON.stringify(await canvasFrames(server, tiles))).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')
}
export async function openLayout(server: string, hash: string, tools: Tool[]) {
  if (hash.length > 6000) throw new Error('Invalid Desktop')
  const parsed = canvasLayout.parse(JSON.parse(atob(hash.replaceAll('-', '+').replaceAll('_', '/'))))
  return resolveFrames(server, parsed, tools)
}

export async function openCanvas(server: string, nodes: CanvasNodeDTO[], tools: Tool[]) {
  const visible = new Set(tools.map(t => t.key))
  const first = nodes.find(n => n.kind === 'frame' && n.meta.desktop)?.meta.desktop
  const items: Tile[] = [], cards: Tile[] = []
  for (const n of nodes) {
    const frame = n.kind === 'frame' && n.meta.desktop
    const key = frame && frame.salt === first?.salt ? frame.key :
      n.kind === 'task' ? 'task/' + n.meta.targetTaskId :
      n.kind === 'database' ? 'view/' + n.meta.targetViewId : ''
    if (!key) continue
    const t = { key, x: n.x, y: n.y, w: Math.min(2560, Math.max(330, n.width)), h: Math.min(1800, Math.max(250, n.height)) }
    if (frame && items.length < limit) items.push(t)
    else if (visible.has(key)) cards.push(t)
  }
  const saved = canvasLayout.safeParse({ salt: first?.salt, items })
  return [...(saved.success ? await resolveFrames(server, saved.data, tools) : []), ...cards].slice(0, limit)
}

async function resolveFrames(server: string, { salt, items }: CanvasLayout, tools: Tool[]) {
  const keys = new Map<string, string>()
  for (let i = 0; i < tools.length; i += 128) {
    await Promise.all(tools.slice(i, i + 128).map(async item => {
      keys.set(await fingerprint(server + salt, item.key), item.key)
    }))
  }
  return items.flatMap(item => {
    const key = keys.get(item.key)
    return key ? [{ ...item, key }] : []
  })
}
export function selectedIndexes(text: string, count: number) {
  const indexes = z.array(z.number().int().min(0).lt(count)).min(1).max(6)
    .parse(JSON.parse(text.replace(/^```(?:json)?\s*|\s*```$/gu, '').trim()))
  return [...new Set(indexes)]
}
