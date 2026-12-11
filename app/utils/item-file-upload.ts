import type { ItemAttachmentDTO } from '~~/shared/data-items'
import { MEDIA_THUMB_BYTES, MEDIA_THUMB_EDGE } from '~~/shared/media'

async function readImageMeta(file: File): Promise<{ width: number | null; height: number | null; thumb: Blob | null }> {
  if (!file.type.startsWith('image/') || file.type === 'image/svg+xml') return { width: null, height: null, thumb: null }
  try {
    const bitmap = await createImageBitmap(file)
    try {
      const width = bitmap.width
      const height = bitmap.height
      const scale = Math.min(1, MEDIA_THUMB_EDGE / Math.max(width, height, 1))
      const canvas = document.createElement('canvas')
      canvas.width = Math.max(1, Math.round(width * scale))
      canvas.height = Math.max(1, Math.round(height * scale))
      const ctx = canvas.getContext('2d')
      if (!ctx) return { width, height, thumb: null }
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
      const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/webp', 0.82))
        ?? await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.82))
      return { width, height, thumb: blob && blob.size <= MEDIA_THUMB_BYTES ? blob : null }
    }
    finally {
      bitmap.close()
    }
  }
  catch {
    return { width: null, height: null, thumb: null }
  }
}

type ApiFn = <T>(path: string, opts?: Record<string, unknown>) => Promise<T>

/** Uploads a file bound to a Data Item, capturing dimensions and generating a thumbnail for images. */
export async function uploadFileForItem(api: ApiFn, itemId: string, file: File): Promise<ItemAttachmentDTO> {
  const { width, height, thumb } = await readImageMeta(file)
  const form = new FormData()
  form.append('file', file, file.name || 'image.png')
  if (width) form.append('width', String(width))
  if (height) form.append('height', String(height))

  const { attachment } = await api<{ attachment: ItemAttachmentDTO }>(`/api/items/${encodeURIComponent(itemId)}/files`, {
    method: 'POST',
    body: form,
  })

  if (thumb) {
    try {
      const { thumbUrl } = await api<{ thumbUrl: string }>(`/api/item-files/${encodeURIComponent(attachment.id)}/thumb`, {
        method: 'PUT',
        body: new Uint8Array(await thumb.arrayBuffer()),
        headers: { 'content-type': thumb.type || 'image/webp' },
      })
      attachment.thumbUrl = thumbUrl
    }
    catch {
      // Original image is already uploaded; thumbnail is an optimization.
    }
  }
  return attachment
}
