import { z } from 'zod'

export const cloudBrowserRegion = 'us-east-1'
export const cloudBrowserViewerDomain = `sandbox.${cloudBrowserRegion}.onlizard.com`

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
