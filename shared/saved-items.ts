import { z } from 'zod'

export const savedTargetSchema = z.object({
  kind: z.enum(['message', 'task', 'item']),
  id: z.string().min(1).max(200),
}).strict()

export type SavedTarget = z.infer<typeof savedTargetSchema>

export type SavedItem = SavedTarget & {
  savedAt: string
  resource: { title: string; path: string; spaceId: string } | null
}
