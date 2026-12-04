import { z } from 'zod'

export const cloudBrowserRegion = 'us-east-1'
export const cloudBrowserViewerDomain = `sandbox.${cloudBrowserRegion}.onlizard.com`
export const cloudBrowserSurface = { width: 2560, height: 1600 }
export const browserViewport = z.object({
  width: z.number().int().min(640).max(cloudBrowserSurface.width),
  height: z.number().int().min(480).max(cloudBrowserSurface.height),
}).strict()

export function fitBrowserViewport(width: number, height: number) {
  if (!width || !height) return undefined
  const limit = Math.min(cloudBrowserSurface.width / width, cloudBrowserSurface.height / height)
  const scale = Math.min(limit, Math.max(1, 640 / width, 480 / height))
  return {
    width: Math.max(640, Math.round(width * scale)),
    height: Math.max(480, Math.round(height * scale)),
  }
}

export const browserUrl = z.string().trim().max(2048).url().transform(value => new URL(value))
  .refine(url => (url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password)
  .transform(url => url.href)

export type BrowserBookmark = {
  id: string
  name: string
  url: string
  editable: boolean
}

export type BrowserProfile = {
  id: string
  name: string
}

export const defaultBrowserProfile = { id: 'personal', name: 'Personal' } as const
export const browserProfileName = z.string().trim().min(1).max(40)
export const browserProfileId = z.union([z.literal(defaultBrowserProfile.id), z.uuid()])

export type BrowserProfileId = z.infer<typeof browserProfileId>

export type BrowserSession =
  | { state: 'waiting' | 'paused' }
  | { state: 'running'; viewer: string }
  | { resized: boolean }
