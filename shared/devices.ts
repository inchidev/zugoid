import { z } from 'zod'

/**
 * Tools an Agent may ask a paired computer to run through cua-driver. Read and act stays bounded to
 * desktop control: arbitrary shell and script execution are deliberately not on this list.
 */
export const DEVICE_TOOLS = [
  'list_apps', 'list_windows', 'get_screen_size', 'get_cursor_position', 'get_desktop_state', 'get_window_state', 'verify_state',
  'launch_app', 'bring_to_front', 'kill_app', 'invoke_menu', 'get_guide',
  'click', 'double_click', 'right_click', 'move_cursor', 'drag', 'scroll', 'type_text', 'press_key', 'hotkey', 'set_value',
  'clipboard_read', 'clipboard_write',
] as const

export type DeviceTool = typeof DEVICE_TOOLS[number]

export const computerUseInput = z.object({
  tool: z.enum(DEVICE_TOOLS),
  args: z.record(z.string(), z.unknown()).default({}).refine(value => JSON.stringify(value).length <= 16_000, 'Arguments are too large; at most 16 KB'),
  deviceId: z.string().min(8).max(64).optional().describe('Omit to use the initiating person’s most recently seen paired computer.'),
}).strict()

export type ComputerUseInput = z.infer<typeof computerUseInput>

export type DeviceDTO = {
  id: string
  name: string
  platform: string
  enabled: boolean
  lastSeen: string | null
  createdAt: string
}

export const DEVICE_FRAME_MAX_B64 = 420_000

export const deviceFrame = z.object({
  id: z.uuid(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
})
