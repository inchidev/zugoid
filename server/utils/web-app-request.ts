import { getQuery, type H3Event } from 'h3'
import { z } from 'zod'
import type { WebAppSelection } from './web-app'
import { parseBody } from './validate'

const querySchema = z.union([
  z.object({ version: z.coerce.number().int().positive() }).strict(),
  z.object({ version: z.coerce.number().int().positive(), factory: z.uuid(), build: z.uuid() }).strict(),
])

export function webAppSelection(event: H3Event): WebAppSelection {
  const query = parseBody(querySchema, getQuery(event))
  return { version: query.version, ...('factory' in query ? { preview: { project: query.factory, build: query.build } } : {}) }
}
