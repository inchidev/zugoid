export const speed = 5.8, step = .04, limit = 5
export type Point = { x: number; y: number }
export type Pilot = Point & { id: string; side: number; ack: number }
export type State = { t: number; pilots: Pilot[]; core: Point & { z: number }; scores: number[]; pause: number }
export function velocity(p: Point) {
  const scale = speed / Math.max(1, Math.hypot(p.x, p.y))
  return { x: p.x * scale, y: p.y * scale }
}
export function bound(p: Point) {
  p.x = Math.max(-4.25, Math.min(4.25, p.x))
  p.y = Math.max(-6.4, Math.min(6.4, p.y))
}
