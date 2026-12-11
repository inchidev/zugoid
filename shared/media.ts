import { z } from 'zod'

/** Who sees an item in Media: only its owner, or everyone in its Space. */
export const MEDIA_VISIBILITY = ['private', 'space'] as const
export type MediaVisibility = typeof MEDIA_VISIBILITY[number]

/** Where an item's capture time came from, best first. `upload` means nothing better was known. */
export const MEDIA_TAKEN_SOURCES = ['exif', 'file', 'upload'] as const
export type MediaTakenSource = typeof MEDIA_TAKEN_SOURCES[number]

/** One request carries at most this much: a Worker reads up to 100 MB of body. Larger files go in parts. */
export const MEDIA_SINGLE_UPLOAD_BYTES = 95 * 1024 * 1024
/**
 * A part of a multipart upload. R2 needs every part but the last to be the same size, at least 5 MiB. A part is read
 * whole before it is stored (not every runtime takes a stream for a part), so it stays well inside a Worker's memory.
 */
export const MEDIA_PART_BYTES = 32 * 1024 * 1024
export const MEDIA_MAX_BYTES = 10 * 1024 * 1024 * 1024
export const MEDIA_THUMB_BYTES = 512 * 1024
export const MEDIA_THUMB_EDGE = 480
export const MEDIA_PAGE = 120

/** Photos and videos only. The type is the file's, checked again on the Server from its first bytes. */
const MEDIA_TYPES: Record<string, string> = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp',
  heic: 'image/heic', heif: 'image/heif', avif: 'image/avif',
  mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', '3gp': 'video/3gpp',
}

export function mediaTypeOfName(name: string): string | null {
  const ext = name.toLowerCase().split('.').pop() ?? ''
  return MEDIA_TYPES[ext] ?? null
}

export const isVideoType = (type: string) => type.startsWith('video/')

/**
 * What the first bytes say a media file is. Container names come from the bytes, never from the name,
 * so nothing but a photo or a video is ever stored or served inline from Media.
 */
export function sniffMediaType(bytes: Uint8Array): string | null {
  const at = (offset: number, ...values: number[]) => values.every((value, index) => bytes[offset + index] === value)
  const ascii = (offset: number, length: number) => String.fromCharCode(...bytes.slice(offset, offset + length))
  if (at(0, 0xFF, 0xD8, 0xFF)) return 'image/jpeg'
  if (at(0, 0x89, 0x50, 0x4E, 0x47)) return 'image/png'
  if (ascii(0, 4) === 'GIF8') return 'image/gif'
  if (ascii(0, 4) === 'RIFF' && ascii(8, 4) === 'WEBP') return 'image/webp'
  if (at(0, 0x1A, 0x45, 0xDF, 0xA3)) return 'video/webm'
  if (ascii(4, 4) === 'ftyp') {
    const brand = ascii(8, 4)
    if (['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis'].includes(brand)) return 'image/heic'
    if (['mif1', 'msf1'].includes(brand)) return 'image/heif'
    if (brand === 'avif' || brand === 'avis') return 'image/avif'
    if (brand === 'qt  ') return 'video/quicktime'
    if (brand.startsWith('3gp')) return 'video/3gpp'
    return 'video/mp4'
  }
  return null
}

/** The same file from the same person is one item: name, size and capture time say it is the same. */
export function mediaImportKey(filename: string, sizeBytes: number, takenAt: string): string {
  return `${filename.toLowerCase()}|${sizeBytes}|${takenAt.slice(0, 19)}`
}

export const mediaUploadSchema = z.object({
  filename: z.string().trim().min(1).max(200),
  sizeBytes: z.coerce.number().int().positive().max(MEDIA_MAX_BYTES),
  takenAt: z.string().datetime({ offset: true }),
  takenAtSource: z.enum(MEDIA_TAKEN_SOURCES),
  width: z.coerce.number().int().positive().max(100_000).nullable().default(null),
  height: z.coerce.number().int().positive().max(100_000).nullable().default(null),
  durationMs: z.coerce.number().int().nonnegative().max(48 * 3600_000).nullable().default(null),
})
export type MediaUploadInput = z.infer<typeof mediaUploadSchema>

export const mediaPatchSchema = z.object({ visibility: z.enum(MEDIA_VISIBILITY) }).strict()

export const mediaListQuery = z.object({
  /** `mine`: my library. `space`: what others in the Space shared. `chats`: photos and videos from conversations. `data`: media attached to Data pages, databases and canvases. */
  source: z.enum(['mine', 'space', 'chats', 'data']).default('mine'),
  cursor: z.string().max(200).optional(),
})

export type MediaItemDTO = {
  id: string
  filename: string
  contentType: string
  sizeBytes: number
  width: number | null
  height: number | null
  durationMs: number | null
  takenAt: string
  takenAtSource: MediaTakenSource
  visibility: MediaVisibility
  mine: boolean
  url: string
  thumbUrl: string | null
  /** Where a photo from a conversation was sent; null for a library or data item. */
  message: { channelId: string; messageId: string; path: string } | null
  /** Which Data Item owns an item attachment; null/undefined for library or chat items. */
  item?: { id: string; title: string; kind: 'page' | 'canvas'; path: string } | null
}

export type MediaPageDTO = { items: MediaItemDTO[]; nextCursor: string | null }

/** `<takenAt>|<id>`: items are ordered by capture time, newest first, and the id breaks ties. */
export function encodeMediaCursor(takenAt: string, id: string): string {
  return `${takenAt}|${id}`
}
export function decodeMediaCursor(cursor: string | undefined): { takenAt: string; id: string } | null {
  if (!cursor) return null
  const [takenAt, id] = cursor.split('|')
  return takenAt && id && !Number.isNaN(Date.parse(takenAt)) ? { takenAt, id } : null
}
