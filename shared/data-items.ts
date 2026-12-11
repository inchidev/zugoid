import { z } from 'zod'
import { DOCUMENT_CONTENT_MAX } from './documents'
import type { DatabaseFieldDTO, LinkedRecordDTO } from './types'
import type { DatabaseValue } from './database'

export const ITEM_COVER_GRADIENTS = [
  { id: 'gradient:dusk', label: 'Dusk', css: 'linear-gradient(135deg, #0f172a 0%, #312e81 55%, #4f46e5 100%)' },
  { id: 'gradient:sunset', label: 'Sunset', css: 'linear-gradient(135deg, #7c2d12 0%, #ea580c 55%, #fbbf24 100%)' },
  { id: 'gradient:forest', label: 'Forest', css: 'linear-gradient(135deg, #064e3b 0%, #059669 55%, #34d399 100%)' },
  { id: 'gradient:ocean', label: 'Ocean', css: 'linear-gradient(135deg, #0c4a6e 0%, #0284c7 55%, #38bdf8 100%)' },
  { id: 'gradient:rose', label: 'Rose', css: 'linear-gradient(135deg, #881337 0%, #e11d48 55%, #fb7185 100%)' },
  { id: 'gradient:slate', label: 'Slate', css: 'linear-gradient(135deg, #1e293b 0%, #475569 55%, #94a3b8 100%)' },
] as const

export function coverGradientCss(cover: string | null | undefined): string | null {
  if (!cover || !cover.startsWith('gradient:')) return null
  return ITEM_COVER_GRADIENTS.find(item => item.id === cover)?.css ?? null
}

const SAFE_COVER_VALUE = /^(?:gradient:[a-z0-9-]+|\/api\/item-files\/[\w./%-]+)$/iu

export const itemContentSchema = {
  title: z.string().trim().min(1).max(500).optional(),
  content: z.string().max(DOCUMENT_CONTENT_MAX).optional(),
  format: z.enum(['html', 'markdown']).default('html'),
  icon: z.string().max(80).nullable().optional(),
  cover: z.string().max(500).regex(SAFE_COVER_VALUE, 'Cover must be a preset gradient or an image stored on this Server').nullable().optional(),
  fullWidth: z.boolean().optional(),
}
export const createItemSchema = z.object({
  ...itemContentSchema,
  kind: z.enum(['page', 'canvas']).default('page'),
  parentId: z.string().min(1).max(200).nullable().optional(),
  databaseId: z.string().min(1).max(200).nullable().optional(),
})
export const updateItemSchema = z
  .object({ ...itemContentSchema, version: z.number().int().positive() })
  .refine((value) => ['title', 'content', 'icon', 'cover', 'fullWidth'].some((key) => key in value), 'No changes')
export const moveItemSchema = z
  .object({
    version: z.number().int().positive(),
    parentId: z.string().min(1).max(200).nullable().optional(),
    databaseId: z.string().min(1).max(200).nullable().optional(),
    discardProperties: z.boolean().default(false),
  })
  .refine((value) => 'parentId' in value || 'databaseId' in value, 'Choose a destination')
export type ItemAttachmentDTO = {
  id: string
  itemId: string
  filename: string
  contentType: string
  sizeBytes: number
  width: number | null
  height: number | null
  url: string
  thumbUrl: string | null
  createdAt: string
}

export type DataItem = {
  id: string
  spaceId: string
  kind: 'page' | 'canvas'
  parentId: string | null
  databaseId: string | null
  title: string
  content: string
  icon: string | null
  cover: string | null
  fullWidth: boolean
  position: number
  version: number
  createdBy: string
  createdAt: string
  updatedAt: string
}
export type DataItemSummary = Omit<DataItem, 'content'>
export type DataItemDetail = DataItem & {
  fields: DatabaseFieldDTO[]
  values: Record<string, DatabaseValue>
  children: DataItemSummary[]
  linked: Record<string, LinkedRecordDTO>
  attachments: ItemAttachmentDTO[]
}
export function itemPath(id: string): string {
  return `/items/${encodeURIComponent(id)}`
}
