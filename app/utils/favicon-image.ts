import { SERVER_FAVICON_SIZE } from '~~/shared/server-favicon'

export const FAVICON_ACCEPT = 'image/png,image/jpeg,image/webp,image/gif,.ico'
export const MAX_FAVICON_SOURCE_BYTES = 2 * 1024 * 1024

/** Fit the entire image in a transparent square, keeping its aspect ratio. */
export async function prepareFaviconImage(source: Blob): Promise<string> {
  if (source.size > MAX_FAVICON_SOURCE_BYTES) throw new Error('Choose an image that is 2 MB or smaller')
  const url = URL.createObjectURL(source)
  try {
    const image = new Image()
    image.src = url
    await image.decode().catch(() => { throw new Error('Choose a readable PNG, JPEG, WebP, GIF, or ICO image') })
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = SERVER_FAVICON_SIZE
    const context = canvas.getContext('2d')
    if (!context) throw new Error('Image editing is unavailable in this browser')
    const scale = SERVER_FAVICON_SIZE / Math.max(image.naturalWidth, image.naturalHeight)
    const width = Math.max(1, Math.round(image.naturalWidth * scale))
    const height = Math.max(1, Math.round(image.naturalHeight * scale))
    context.imageSmoothingQuality = 'high'
    context.drawImage(image, Math.floor((canvas.width - width) / 2), Math.floor((canvas.height - height) / 2), width, height)
    const png = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'))
    if (!png) throw new Error('Could not create a favicon')
    return btoa(String.fromCharCode(...new Uint8Array(await png.arrayBuffer())))
  }
  finally {
    URL.revokeObjectURL(url)
  }
}
