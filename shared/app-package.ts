import { z } from 'zod'

const key = z.string().regex(/^[a-z][a-zA-Z0-9_]{0,39}$/)
const label = z.string().trim().min(1).max(60)
const scalar = z.union([z.string().max(4000), z.number().finite(), z.boolean(), z.null()])
const creatable = z.enum(['text', 'date', 'boolean', 'number'])
const field = z.object({ name: label, type: creatable }).strict()
const linkedField = field.extend({ type: creatable.or(z.literal('select')) })
const handler = z.object({
  name: key, code: z.string().min(1).max(32000),
  reads: z.array(key).max(8),
  write: z.object({ source: key, action: z.enum(['create', 'update', 'trash']) }).strict().optional(),
}).strict()
const resource = z.object({
  key, label,
  fields: z.array(linkedField).max(30),
  actions: z.array(z.enum(['create', 'update', 'trash'])).max(3),
  examples: z.array(z.object({ title: label, values: z.record(z.string(), scalar) }).strict()).max(50).optional(),
}).strict()

/** The four source files accepted by the Unot multiplayer SDK. No credentials or guest links. */
const moduleText = z.string().min(1).max(850000)
export const matchSchema = z.object({
  format: z.literal('multiplayer'), title: z.string().trim().min(1).max(48),
  files: z.object({ 'client/main.ts': moduleText, 'client/style.css': z.string().max(850000), 'server.ts': moduleText, 'shared.ts': moduleText }).strict(),
}).strict()
const unique = (values: string[]) => new Set(values).size === values.length
export const packageSchema = z.object({
  format: z.literal('zugoid-app-v2'),
  id: z.string().regex(/^[a-z][a-z0-9.-]{1,79}$/),
  version: z.string().regex(/^[0-9A-Za-z][0-9A-Za-z._-]{0,39}$/),
  resources: z.array(resource).max(8),
  handlers: z.array(handler).max(12).optional(),
  html: z.string().trim().min(1).max(750000).optional(),
  unot: matchSchema.optional(),
}).strict().superRefine((value, ctx) => {
  const issue = (message: string) => ctx.addIssue({ code: 'custom', message })
  if (!value.html && !value.unot) issue('Provide an HTML interface or a multiplayer game')
  if (!unique(value.resources.map(r => r.key)) || !unique(value.resources.map(r => r.label.toLowerCase()))) issue('Use distinct resource names')
  if (!unique((value.handlers ?? []).map(h => h.name))) issue('Duplicate handler')
  for (const h of value.handlers ?? []) {
    const write = h.write
    if (!unique(h.reads) || h.reads.some(k => !value.resources.some(r => r.key === k)) ||
        (write && !value.resources.some(r => r.key === write.source && r.actions.includes(write.action)))) issue('Invalid handler permissions for ' + h.name)
  }
  for (const r of value.resources) {
    if (r.actions.length && r.fields.some(f => f.type === 'select')) issue('Select fields require a read-only resource')
    if (!unique(r.fields.map(f => f.name.toLowerCase())) || !unique(r.actions)) issue('Duplicate field or action in ' + r.key)
    for (const row of r.examples ?? []) for (const [name, v] of Object.entries(row.values)) {
      const f = r.fields.find(candidate => candidate.name === name)
      if (!f || (v !== null && typeof v !== (f.type === 'text' || f.type === 'date' || f.type === 'select' ? 'string' : f.type))) issue('Invalid example in ' + r.key)
    }
  }
  const bytes = (data: unknown) => new TextEncoder().encode(JSON.stringify(data)).length
  if (value.unot && bytes(value.unot.files) > 850000) issue('Game sources exceed 850 KB')
  if (bytes(value) > 900000) issue('Package exceeds 900 KB')
})
export type AppPackage = z.infer<typeof packageSchema>
export const matchVersionSchema = z.object({
  id: z.string().regex(/^m[a-f0-9]{14}$/), version: z.number().int().positive().max(999999999),
})
export const releaseSchema = z.object({
  id: z.string(), version: z.string(), digest: z.string().regex(/^[0-9a-f]{64}$/),
  managed: z.array(key).optional(),
  additions: z.array(field.extend({ source: key, id: z.string() })).optional(),
  match: matchVersionSchema.optional(),
  game: z.boolean(),
  gameOnly: z.boolean(),
  expiresAt: z.iso.datetime().optional(),
  playUrl: z.string().regex(/^https:\/\/(?:dev\.)?unot\.app\/join#m[a-f0-9]{14}\.[1-9]\d{0,8}\.[A-Za-z0-9_-]{24}$/).optional(),
}).strict()
export type AppRelease = z.infer<typeof releaseSchema>
