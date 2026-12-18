import { defineGame } from '../sdk/server.ts'
import { bound, step, velocity, limit, type Point, type Pilot, type State } from './shared.ts'

const pilots = new Map<string, Pilot>()
const orders = new Map<string, Point & { seq: number; at: number }>()
let t = 0, pause = 0
const scores = [0, 0]
const core = { x: 0, y: 0, z: .43 }
const drift = { x: 0, y: 0, z: 0 }
const home = (side: number) => side ? -4.5 : 4.5
function reset() {
  Object.assign(core, { x: 0, y: 0, z: .43 })
  Object.assign(drift, { x: 0, y: 0, z: 0 })
  for (const p of pilots.values()) { p.x = 0; p.y = home(p.side) }
}
export default defineGame({
  maxPlayers: 2, tickMs: 40,
  create() {},
  join(ctx, player) {
    const id = player.id
    const side = pilots.get(id)?.side ?? Number([...pilots.values()].some(p => !p.side))
    pilots.set(id, { id, side, x: 0, y: home(side), ack: -1 })
    orders.delete(id)
  },
  leave(ctx, id) {
    pilots.delete(id)
    orders.delete(id)
    scores.fill(0)
    pause = 0
    reset()
  },
  presence(ctx, id, online) { if (!online) orders.delete(id) },
  message(ctx, id, type, data) {
    if (type !== 'drive' || !data || typeof data !== 'object') return
    const { x, y, seq } = data as Record<string, number>
    if (!Number.isSafeInteger(seq) || seq <= (orders.get(id)?.seq ?? -1) || !Number.isFinite(x) || !Number.isFinite(y)) return
    orders.set(id, { x, y, seq, at: ctx.now })
  },
  tick(ctx) {
    t += step
    if (pause > 0) {
      pause = Math.max(0, pause - step)
      if (!pause) {
        if (Math.max(...scores) === limit) scores.fill(0)
        reset()
      }
    } else {
      for (const p of pilots.values()) {
        const order = orders.get(p.id)
        const v = order && ctx.now - order.at < 700 ? velocity(order) : { x: 0, y: 0 }
        p.x += v.x * step
        p.y += v.y * step
        bound(p)
        if (order) p.ack = order.seq
        const dx = core.x - p.x, dy = core.y - p.y, distance = Math.hypot(dx, dy)
        if (distance >= 1.12 || core.z > 1.25) continue
        const nx = distance ? dx / distance : 0, ny = distance ? dy / distance : p.side ? 1 : -1
        core.x = p.x + 1.12 * nx
        core.y = p.y + 1.12 * ny
        const impulse = Math.max(0, (v.x - drift.x) * nx + (v.y - drift.y) * ny)
        drift.x += 1.68 * impulse * nx
        drift.y += 1.68 * impulse * ny
        drift.z = Math.min(4, impulse * .6)
      }
      const k = Math.min(.987, 13 / Math.max(.01, Math.hypot(drift.x, drift.y)))
      drift.x *= k
      drift.y *= k
      drift.z -= step * 15
      core.x += drift.x * step
      core.y += drift.y * step
      core.z += drift.z * step
      if (core.z < .43) { core.z = .43; drift.z = Math.max(0, -drift.z * .4) }
      if (Math.abs(core.x) >= 4.57) {
        core.x = Math.sign(core.x) * 4.57
        drift.x = -Math.sign(core.x) * Math.abs(drift.x) * .93
      }
      if (Math.abs(core.y) >= 6.77) {
        if (Math.abs(core.x) < 1.9 && core.z < 1.65) {
          const side = core.y < 0 ? 0 : 1
          scores[side]++
          pause = scores[side] === limit ? 3.5 : 1.2
        } else {
          core.y = Math.sign(core.y) * 6.77
          drift.y = -Math.sign(core.y) * Math.abs(drift.y) * .93
        }
      }
    }
    ctx.set('rink', { t, pilots: [...pilots.values()], core, scores, pause } satisfies State)
  },
})
