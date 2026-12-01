import { DEFAULT_SERVER_FAVICON } from '../../../shared/server-favicon'
import { cf } from '../../utils/cf'
import { readServerFavicon } from '../../utils/server-favicon'

/** Public branding for browser tabs, including the sign-in page. */
export default defineEventHandler(async (event) => {
  const { env } = cf(event)
  const png = await readServerFavicon(env.DB)
  setHeader(event, 'Cache-Control', 'no-store')
  if (!png) return sendRedirect(event, DEFAULT_SERVER_FAVICON, 302)
  setHeader(event, 'Content-Type', 'image/png')
  return Buffer.from(png, 'base64')
})
