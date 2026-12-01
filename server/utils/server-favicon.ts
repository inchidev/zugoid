import type { D1Database } from '@cloudflare/workers-types'
import { SERVER_FAVICON_SIZE } from '../../shared/server-favicon'
import { readServerSetting, sha256Hex } from '../../shared/server-settings'

export const SERVER_FAVICON_KEY = 'server.favicon'
export const MAX_FAVICON_BASE64_LENGTH = 8192

export const readServerFavicon = (db: D1Database) => readServerSetting(db, SERVER_FAVICON_KEY)
export const faviconVersion = (png: string | null) => png ? sha256Hex(png) : null

export function isFaviconPng(png: string): boolean {
  const bytes = Buffer.from(png, 'base64')
  // Signature, IHDR type and length, then the PNG's big-endian dimensions.
  return bytes.length >= 45
    && bytes.subarray(0, 16).toString('hex') === '89504e470d0a1a0a0000000d49484452'
    && bytes.readUInt32BE(16) === SERVER_FAVICON_SIZE
    && bytes.readUInt32BE(20) === SERVER_FAVICON_SIZE
}
