import { z } from 'zod'

const key = z.string().regex(/^[a-z][a-z0-9-]{0,47}$/)
const identity = {
  publisher: z.string().regex(/^[a-z0-9][a-z0-9.-]{0,99}$/),
  id: key,
}
export const kitAgentRef = z.object({ ...identity, key }).strict()
const unique = (items: string[]) => new Set(items).size === items.length
const feature = z.enum(['kits.core.v1', 'factory-operations-v1', 'web.search', 'image.describe', 'video.analyze', 'image.generate'])
const permission = z.enum(['sendMessages', 'browseWeb', 'readProjects', 'proposeCode', 'readTasks', 'executeTasks'])
const input = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('model'), key, tools: z.literal(true) }).strict(),
  z.object({ kind: z.literal('localRole'), key, permissions: z.array(permission).min(1).max(6).refine(unique) }).strict(),
])
const resource = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('channel'), key, name: z.string().regex(/^[a-z0-9_-]{1,80}$/), topic: z.string().max(200), visibility: z.literal('private') }).strict(),
  z.object({ kind: z.literal('agent'), key, name: z.string().min(1).max(80).refine(s => s.trim() === s),
    instructions: z.string().min(1).max(12000), roleRef: key, modelRef: key }).strict(),
])
const membership = z.object({ subjectRef: key, targetRef: key, actions: z.tuple([z.literal('read')]) }).strict()

export const kitManifest = z.object({
  format: z.literal('zugoid-kit-v1'), ...identity,
  version: z.string().regex(/^(?:0|[1-9]\d{0,7})(?:\.(?:0|[1-9]\d{0,7})){2}$/),
  requires: z.object({ features: z.array(feature).min(1).max(6).refine(keys => unique(keys) && keys.includes('kits.core.v1')) }).strict(),
  inputs: z.array(input).min(2).max(5),
  resources: z.array(resource).min(1).max(8),
  requestedAccess: z.array(membership).max(16),
}).strict().refine(m => {
  const nodes = [...m.inputs, ...m.resources]
  const kind = (ref: string) => nodes.find(n => n.key === ref)?.kind
  const agents = m.resources.filter(r => r.kind === 'agent')
  return unique(nodes.map(n => n.key)) && agents.length > 0 && agents.length <= 4
    && m.inputs.filter(i => i.kind === 'model').length === 1
    && m.inputs.every(i => agents.some(a => a.modelRef === i.key || a.roleRef === i.key))
    && agents.every(a => kind(a.roleRef) === 'localRole' && kind(a.modelRef) === 'model')
    && unique(m.resources.filter(r => r.kind === 'channel').map(r => r.name))
    && unique(m.requestedAccess.map(a => a.subjectRef + ':' + a.targetRef))
    && m.requestedAccess.every(a => kind(a.subjectRef) === 'agent' && kind(a.targetRef) === 'channel')
}, 'Invalid Kit keys or references')

export type KitManifest = z.infer<typeof kitManifest>
export type KitRef = z.infer<typeof kitAgentRef>

const hash = z.string().regex(/^[0-9a-f]{64}$/)
const intent = {
  manifest: z.string().min(1).max(100_000),
  model: z.string().min(1).max(200),
  activate: z.boolean().default(false),
  rollback: z.boolean().default(false),
}
export const kitRequest = z.discriminatedUnion('action', [
  z.object({ action: z.literal('list') }).strict(),
  z.object({ action: z.literal('plan'), ...intent }).strict(),
  z.object({ action: z.literal('apply'), ...intent, requestId: z.uuid(), confirmation: z.object({ hash, expires: z.number().int() }).strict() }).strict(),
  z.object({ action: z.literal('history'), ...identity }).strict(),
  z.object({ action: z.literal('export'), ...identity, revision: z.number().int().positive() }).strict(),
])

/** Strip formatting outside quoted strings only. Keep duplicate keys visible to the canonical JSON check. */
export function compactKit(raw: string) {
  let quoted = false, start = 0, compact = ''
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]!
    if (quoted && ch === '\\') { i++; continue }
    if (ch === '"') quoted = !quoted
    if (!quoted && /[ \t\r\n]/.test(ch)) {
      compact += raw.slice(start, i)
      start = i + 1
    }
  }
  return compact + raw.slice(start)
}
