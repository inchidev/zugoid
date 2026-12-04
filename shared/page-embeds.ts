import { appPath, databasePath } from './paths'

export type PageEmbed =
  | { kind: 'database'; resourceId: string; viewId: string }
  | { kind: 'app'; resourceId: string; viewId: null }

const id = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i

export function pageEmbed(kind: unknown, resourceId: unknown, viewId: unknown): PageEmbed | null {
  if (typeof resourceId !== 'string' || !id.test(resourceId)) return null
  if (kind === 'app') return { kind, resourceId, viewId: null }
  if (kind !== 'database' || typeof viewId !== 'string') return null
  if (!id.test(viewId) && viewId !== `default:${resourceId}`) return null
  return { kind, resourceId, viewId }
}

export function pageEmbedAttributes(embed: PageEmbed): Record<string, string> {
  return {
    'data-zugoid-embed': embed.kind,
    'data-resource-id': embed.resourceId,
    ...(embed.viewId ? { 'data-view-id': embed.viewId } : {}),
  }
}

export function pageEmbedPath(embed: PageEmbed) {
  return embed.kind === 'database' ? databasePath(embed.resourceId, false, embed.viewId) : appPath(embed.resourceId)
}
