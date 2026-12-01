export const SERVER_FAVICON_SIZE = 32
export const DEFAULT_SERVER_FAVICON = '/favicon-32x32.png'

export function serverFaviconPath(version?: string | null): string {
  return version ? `/api/setup/favicon?v=${encodeURIComponent(version)}` : DEFAULT_SERVER_FAVICON
}
