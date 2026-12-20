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

const unique = (values: string[]) => new Set(values).size === values.length
export const packageSchema = z.object({
  format: z.literal('zugoid-app-v2'),
  id: z.string().regex(/^[a-z][a-z0-9.-]{1,79}$/),
  version: z.string().regex(/^[0-9A-Za-z][0-9A-Za-z._-]{0,39}$/),
  resources: z.array(resource).max(8),
  handlers: z.array(handler).max(12).optional(),
  html: z.string().trim().min(1).max(750000),
}).strict().superRefine((value, ctx) => {
  const issue = (message: string) => ctx.addIssue({ code: 'custom', message })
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
  if (bytes(value) > 900000) issue('Package exceeds 900 KB')
})
export type AppPackage = z.infer<typeof packageSchema>
export const releaseSchema = z.object({
  id: z.string(), version: z.string(), digest: z.string().regex(/^[0-9a-f]{64}$/),
  managed: z.array(key).optional(),
  additions: z.array(field.extend({ source: key, id: z.string() })).optional(),
}).strip()
export type AppRelease = z.infer<typeof releaseSchema>
