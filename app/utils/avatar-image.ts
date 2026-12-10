import { MAX_AVATAR_BYTES } from '~~/shared/avatar'

export const AVATAR_ACCEPT = 'image/png,image/jpeg,image/webp,image/gif'
const AVATAR_SIZE = 512

/** Largest centered square inside a `width` × `height` image. */
export function centerSquare(width: number, height: number) {
  const size = Math.min(width, height)
  return { x: Math.floor((width - size) / 2), y: Math.floor((height - size) / 2), size }
}

function loadImageElement(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file)
    const img = new Image()
    img.decoding = 'async'
    img.onload = () => {
      URL.revokeObjectURL(url)
      resolve(img)
    }
    img.onerror = () => {
      URL.revokeObjectURL(url)
      reject(new Error('Could not read that image'))
    }
    img.src = url
  })
}

function encodeCanvas(canvas: HTMLCanvasElement, mime: string, quality?: number): Promise<Blob | null> {
  return new Promise(resolve => canvas.toBlob(resolve, mime, quality))
}

/**
 * Crops a picked image to a centered square no larger than 512px so every avatar renders the same
 * in round frames. GIFs pass through untouched to keep animation.
 */
export async function prepareAvatarImage(file: File): Promise<Blob> {
  if (!AVATAR_ACCEPT.split(',').includes(file.type)) throw new Error('Choose a PNG, JPEG, WebP, or GIF image')
  if (file.type === 'image/gif') {
    if (file.size > MAX_AVATAR_BYTES) throw new Error('Animated avatars must be 2 MB or smaller')
    return file
  }
  const img = await loadImageElement(file)
  const canvas = document.createElement('canvas')
  try {
    const crop = centerSquare(img.naturalWidth || img.width, img.naturalHeight || img.height)
    const size = Math.min(crop.size, AVATAR_SIZE)
    canvas.width = size
    canvas.height = size
    const context = canvas.getContext('2d')
    if (!context) throw new Error('Image editing is unavailable in this browser')
    context.imageSmoothingQuality = 'high'
    context.drawImage(img, crop.x, crop.y, crop.size, crop.size, 0, 0, size, size)

    // Safari silently returns image/png when asked for image/webp; fall back to JPEG for photos
    // so large camera images stay compact and well under the 2 MB limit.
    const webp = await encodeCanvas(canvas, 'image/webp', 0.9)
    let blob: Blob | null = webp?.type === 'image/webp' ? webp : null
    if (!blob) {
      blob = file.type === 'image/jpeg'
        ? await encodeCanvas(canvas, 'image/jpeg', 0.88)
        : (await encodeCanvas(canvas, 'image/png'))
    }
    if (blob && blob.size > MAX_AVATAR_BYTES) {
      blob = await encodeCanvas(canvas, 'image/jpeg', 0.82)
    }
    if (!blob) throw new Error('Could not process that image')
    if (blob.size > MAX_AVATAR_BYTES) throw new Error('Avatar must be 2 MB or smaller')
    return blob
  }
  finally {
    // Release GPU/canvas backing memory immediately on iOS WebKit.
    canvas.width = 0
    canvas.height = 0
  }
}
