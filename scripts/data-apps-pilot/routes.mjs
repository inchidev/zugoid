import { z } from 'zod'

const integer = z.int().nonnegative()
const app = z.strictObject({
  name: z.literal('Orders'),
  fields: z.union([z.tuple([z.literal('customer')]), z.tuple([z.literal('customer'), z.literal('delivery')])]),
})
const operations = {
  activate: z.strictObject({ epoch: integer, app, digest: z.string() }),
  edit: z.strictObject({ epoch: integer, revision: integer, key: z.uuid(), price: integer, delivery: z.iso.date().optional() }),
  seed: z.strictObject({ start: integer.positive(), count: integer.positive().max(5000) }),
  read: z.strictObject({}),
  page: z.strictObject({ price: z.int(), id: integer }),
  dump: z.strictObject({ table: z.string(), after: z.union([integer, z.string()]) }),
  restore: z.strictObject({ table: z.string(), rows: z.array(z.array(z.union([z.string(), integer, z.null()]))).max(4000) }),
}

export function withPilot(server) {
  return {
    ...server,
    async fetch(request, env, ctx) {
      const path = new URL(request.url).pathname
      if (!path.startsWith('/__pilot/')) return server.fetch(request, env, ctx)
      const [, , database, op] = path.split('/')
      const auth = request.headers.get('Authorization')
      const editor = auth === 'Bearer ' + env.PILOT_EDITOR
      const reader = editor || auth === 'Bearer ' + env.PILOT_READER
      const allowed = auth === 'Bearer ' + env.PILOT_ADMIN || (database === 'live' &&
        ((reader && ['read', 'page'].includes(op)) || (editor && op === 'edit')))
      if (request.method !== 'POST' || !['live', 'preview', 'restored'].includes(database)
        || !Object.hasOwn(operations, op) || !allowed) {
        return new Response(null, { status: 403 })
      }
      const parsed = operations[op].safeParse(await request.json())
      if (!parsed.success || (op === 'restore' && database !== 'restored')) return new Response(null, { status: 400 })
      const input = parsed.data
      const db = env.PILOT.getByName(database)
      if (op === 'activate') {
        const bytes = new TextEncoder().encode(JSON.stringify(input.app))
        const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)).toHex()
        if (digest !== input.digest) return new Response(null, { status: 400 })
        return Response.json(await db.activate(input.epoch, input.app))
      }
      return Response.json(await db[op](input))
    },
  }
}
