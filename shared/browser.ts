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
