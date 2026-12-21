import { z } from 'zod'

const target = z.string().trim().min(1).max(160)
export const observeDesktop = z.object({ search: z.string().max(120).optional() }).strict()
export const arrangeDesktop = z.object({
  action: z.enum(['open', 'focus', 'close', 'move', 'grow', 'shrink', 'fit', 'pan', 'arrange', 'zoomIn', 'zoomOut', 'undo', 'redo']),
  targets: z.array(target).min(1).max(6).optional().describe('Window names or refs, left to right. One for focus, close, move, grow or shrink.'),
  direction: z.enum(['left', 'right', 'up', 'down']).optional(),
}).strict()
export const observeWindow = z.object({ window: target }).strict()
export const controlWindow = observeWindow.extend({
  action: z.enum(['click', 'fill', 'scroll']),
  element: z.string().regex(/^e[0-9]+$/u).optional().describe('A ref from the latest observation of this window.'),
  text: z.string().max(1500).optional(),
  direction: z.enum(['up', 'down', 'left', 'right']).optional(),
})
export const desktopOperation = z.discriminatedUnion('tool', [
  observeDesktop.extend({ tool: z.literal('observe_desktop') }),
  arrangeDesktop.extend({ tool: z.literal('arrange_desktop') }),
  observeWindow.extend({ tool: z.literal('observe_window') }),
  controlWindow.extend({ tool: z.literal('control_window') }),
])
export type DesktopOperation = z.infer<typeof desktopOperation>
export type DesktopLanguage = 'ru' | 'en'
export type DesktopRequest = {
  memberId: string
  sourceMessageId: string
  runId: string
  operation: DesktopOperation
}
export type DesktopEvent =
  | { t: 'desktop.started'; clientId: string; runId: string | null }
  | { t: 'desktop.request'; clientId: string; runId: string; callId: string; operation: DesktopOperation }
export const desktopResult = z.object({
  t: z.literal('desktop.result'), callId: z.uuid(), result: z.string().max(16000),
}).strict()
