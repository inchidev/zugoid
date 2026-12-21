import { z } from 'zod'

const index = z.number().int().min(0).max(59)
const direction = z.enum(['left', 'right', 'up', 'down'])
export const desktopCommand = z.union([
  z.object({ action: z.enum(['fit', 'zoomIn', 'zoomOut', 'arrange', 'undo', 'redo', 'list']) }).strict(),
  z.object({ action: z.literal('pan'), direction }).strict(),
  z.object({ action: z.literal('open'), targets: z.array(index).min(1).max(6) }).strict(),
  z.object({ action: z.enum(['close', 'focus', 'grow', 'shrink']), target: index }).strict(),
  z.object({ action: z.literal('move'), target: index, direction }).strict(),
  z.object({ action: z.literal('answer'), reply: z.string().trim().min(1).max(400) }).strict(),
])
export type DesktopCommand = z.infer<typeof desktopCommand>
export function parseCommand(value: unknown, count: number) {
  const command = desktopCommand.parse(value)
  const targets = 'targets' in command ? command.targets : 'target' in command ? [command.target] : []
  if (targets.some(i => i >= count)) throw new Error('Unknown window')
  return command
}
