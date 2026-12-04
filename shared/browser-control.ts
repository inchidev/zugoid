import { z } from 'zod'

const frameId = z.uuid()
const point = {
  x: z.number().int().nonnegative().max(4096),
  y: z.number().int().nonnegative().max(4096),
}

export const browserControlInput = z.discriminatedUnion('action', [
  z.object({ action: z.literal('observe') }).strict(),
  z.object({ action: z.literal('click'), frameId, ...point }).strict(),
  z.object({
    action: z.literal('scroll'), frameId, ...point,
    direction: z.enum(['up', 'down', 'left', 'right']),
    steps: z.number().int().min(1).max(12),
  }).strict(),
  z.object({
    action: z.literal('type'), frameId, text: z.string().min(1).max(3000), replace: z.boolean().optional(),
  }).strict(),
  z.object({ action: z.literal('reload'), frameId }).strict(),
])
export type BrowserControl = z.infer<typeof browserControlInput>
