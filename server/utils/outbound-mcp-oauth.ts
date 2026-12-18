import {
  discoverAuthorizationServerMetadata,
  discoverOAuthProtectedResourceMetadata,
  exchangeAuthorization,
  extractWWWAuthenticateParams,
  OAuthError,
  refreshAuthorization,
  registerClient,
  startAuthorization,
  type AuthorizationServerMetadata,
  type FetchLike,
  type OAuthTokens,
} from '@modelcontextprotocol/client'
import { z } from 'zod'
import { decryptSecret, encryptSecret, type EncryptedSecret } from '../../shared/encrypted-secret'
import { nowIso } from '../../shared/ids'
import { mcpEndpointProblem } from '../../shared/outbound-mcp'
import { readServerSetting, writeServerSetting } from '../../shared/server-settings'
import { readLimitedStream } from '../../workers/inbound-email-signature'
import type { ZugoidEnv } from '../../workers/env'
import { fail } from './cf'

const attemptPrefix = 'mcp.outbound.oauth.attempt.'
const attemptLifetime = 10 * 60_000
const refreshLeadTime = 60_000
const tokenPattern = /^[A-Za-z0-9._~+/-]+=*$/u
const scopePattern = /^[\x21\x23-\x5b\x5d-\x7e]+$/u

export const MCP_OAUTH_COOKIE = 'zugoid-mcp-oauth'
export const MCP_OAUTH_COOKIE_AGE = attemptLifetime / 1000

export const outboundMcpOAuthInput = z.object({
  scopes: z.string().trim().max(500).default(''),
  issuer: z.string().trim().max(2048).default(''),
}).strict()

type ClientRegistration = {
  metadata: AuthorizationServerMetadata
  clientId: string
  resource: string
  redirectUri: string
  requestedScope: string
}
type OAuthAttempt = ClientRegistration & {
  connectionId: string
  revision: number
  browserBinding: string
  verifier: string
}
type OAuthCredential = ClientRegistration & {
  accessToken: string
  refreshToken?: string
  expiresAt: number | null
  grantedScope?: string
}
type ConnectionVersion = { id: string; serverId: string; revision: number; endpoint: string | null }

const credentialScope = (row: ConnectionVersion) => `outbound-mcp:${row.serverId}:${row.id}`
const randomState = () => Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url')
const scopeList = (value: string) => [...new Set(value.trim().split(/\s+/u).filter(Boolean))]

function encryptionKey(env: ZugoidEnv) {
  if (!env.AUTH_SECRET || env.AUTH_SECRET.length < 32) fail(503, 'mcp_encryption', 'Server credential encryption is unavailable')
  return env.AUTH_SECRET
}

function oauthUrl(value: string, localOrigin: string, allowedOrigin?: string) {
  if (mcpEndpointProblem(value, localOrigin)) fail(400, 'mcp_oauth_destination', 'OAuth requires a public HTTPS destination outside this Server')
  const url = new URL(value)
  if (allowedOrigin && url.origin !== allowedOrigin) fail(400, 'mcp_oauth_destination', 'OAuth changed its approved destination')
  return url
}

// The SDK handles the protocol. The broker pins network destinations and bounds all remote bodies.
function oauthFetch(allowedOrigin: string, localOrigin: string, signal: AbortSignal): FetchLike {
  return async (input, init) => {
    const url = oauthUrl(String(input), localOrigin, allowedOrigin)
    const headers = new Headers(init?.headers)
    headers.delete('cookie')
    const response = await fetch(url.href, {
      ...init,
      headers,
      credentials: 'omit',
      redirect: 'manual',
      signal: AbortSignal.any([signal, ...(init?.signal ? [init.signal] : [])]),
    })
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel()
      fail(502, 'mcp_oauth_redirect', 'MCP OAuth endpoints cannot redirect')
    }
    if (!response.body) return response
    const body = await readLimitedStream(response.body, 64_000)
    if (!body.ok && body.reason === 'too-large') fail(502, 'mcp_oauth_response', 'MCP OAuth response exceeded its limit')
    return new Response(body.ok ? new TextDecoder().decode(body.bytes) : null, { status: response.status, headers: response.headers })
  }
}

async function discoverRegistration(resource: URL, localOrigin: string, input: z.infer<typeof outboundMcpOAuthInput>) {
  const signal = AbortSignal.timeout(15_000)
  const resourceFetch = oauthFetch(resource.origin, localOrigin, signal)
  // Only the Owner's saved endpoint is probed. No credentials are sent during discovery.
  const probe = await resourceFetch(resource)
  const challenge = probe.status === 401 ? extractWWWAuthenticateParams(probe) : {}
  await probe.body?.cancel()
  if (challenge.resourceMetadataUrl) oauthUrl(challenge.resourceMetadataUrl.href, localOrigin, resource.origin)
  const protectedResource = await discoverOAuthProtectedResourceMetadata(resource, {
    resourceMetadataUrl: challenge.resourceMetadataUrl,
  }, resourceFetch)
  if (protectedResource.resource !== resource.href) fail(400, 'mcp_oauth_resource', 'OAuth metadata must identify the saved MCP URL exactly')

  const explicit = input.issuer ? oauthUrl(input.issuer, localOrigin) : null
  if (explicit?.search) fail(400, 'mcp_oauth_issuer', 'An OAuth issuer URL cannot contain a query')
  const issuer = protectedResource.authorization_servers?.find(value => {
    if (explicit) return value === input.issuer || value === explicit.href
    try { return new URL(value).origin === resource.origin } catch { return false }
  })
  if (!issuer) fail(400, 'mcp_oauth_issuer', 'Enter the OAuth issuer URL if it uses a different domain from the MCP URL')
  const issuerUrl = oauthUrl(issuer, localOrigin, explicit?.origin ?? resource.origin)
  if (issuerUrl.search) fail(400, 'mcp_oauth_issuer', 'An OAuth issuer URL cannot contain a query')
  const issuerFetch = oauthFetch(issuerUrl.origin, localOrigin, signal)
  const metadata = await discoverAuthorizationServerMetadata(issuer, { fetchFn: issuerFetch })
  if (!metadata || metadata.issuer !== issuer || !metadata.code_challenge_methods_supported?.includes('S256')) {
    fail(400, 'mcp_oauth_metadata', 'The OAuth issuer must support authorization code with S256 PKCE')
  }
  oauthUrl(metadata.authorization_endpoint, localOrigin, issuerUrl.origin)
  oauthUrl(metadata.token_endpoint, localOrigin, issuerUrl.origin)
  if (!metadata.token_endpoint_auth_methods_supported?.includes('none')) {
    fail(400, 'mcp_oauth_client', 'This OAuth issuer must support public clients')
  }

  const advertised = protectedResource.scopes_supported ?? metadata.scopes_supported ?? []
  const requested = scopeList(input.scopes || challenge.scope || '')
  if (requested.some(scope => !scopePattern.test(scope))) fail(400, 'mcp_oauth_scope', 'Enter valid OAuth scopes separated by spaces')
  if (!requested.some(scope => scope !== 'offline_access') && advertised.some(scope => scope !== 'offline_access')) {
    fail(400, 'mcp_oauth_scope', 'Enter the scopes to request from the MCP server. For another Zugoid Server, use a read scope such as messages:read.')
  }
  const canRefresh = metadata.grant_types_supported?.includes('refresh_token') ?? false
  if (canRefresh && advertised.includes('offline_access') && !requested.includes('offline_access')) requested.push('offline_access')
  return { metadata, issuerFetch, requestedScope: requested.join(' '), canRefresh }
}

export async function beginMcpOAuth(
  env: ZugoidEnv,
  row: ConnectionVersion,
  browserBinding: string,
  redirectUri: string,
  input: z.infer<typeof outboundMcpOAuthInput>,
  previous: string | null,
) {
  const secret = encryptionKey(env)
  const localOrigin = new URL(redirectUri).origin
  const resource = oauthUrl(row.endpoint ?? '', localOrigin)
  const old = previous ? await readOAuthCredential(env, row, previous) : null
  let registration: ClientRegistration
  let authorization: Awaited<ReturnType<typeof startAuthorization>>
  const state = randomState()
  try {
    const { metadata, issuerFetch, requestedScope, canRefresh } = await discoverRegistration(resource, localOrigin, {
      scopes: input.scopes || old?.requestedScope || '',
      issuer: input.issuer || old?.metadata.issuer || '',
    })
    let clientId = old?.metadata.issuer === metadata.issuer && old.redirectUri === redirectUri
      && old.requestedScope === requestedScope ? old.clientId : undefined
    if (!clientId) {
      if (!metadata.registration_endpoint) fail(400, 'mcp_oauth_registration', 'This OAuth issuer must support dynamic client registration')
      oauthUrl(metadata.registration_endpoint, localOrigin, new URL(metadata.issuer).origin)
      const client = await registerClient(metadata.issuer, {
        metadata,
        clientMetadata: {
          client_name: 'Zugoid',
          redirect_uris: [redirectUri],
          response_types: ['code'],
          grant_types: canRefresh ? ['authorization_code', 'refresh_token'] : ['authorization_code'],
          token_endpoint_auth_method: 'none',
        },
        scope: requestedScope || undefined,
        fetchFn: issuerFetch,
      })
      if (client.client_secret || client.token_endpoint_auth_method !== 'none' || !client.redirect_uris.includes(redirectUri)) {
        fail(400, 'mcp_oauth_client', 'The OAuth issuer did not register a public client for this callback')
      }
      clientId = client.client_id
    }
    registration = { metadata, clientId, resource: resource.href, redirectUri, requestedScope }
    authorization = await startAuthorization(metadata.issuer, {
      metadata, clientInformation: { client_id: clientId, token_endpoint_auth_method: 'none' },
      redirectUrl: redirectUri, scope: requestedScope || undefined, state, resource: resource.href,
    })
  } catch (error) {
    if (oauthFailureCode(error)?.startsWith('mcp_oauth_')) throw error
    fail(502, 'mcp_oauth_discovery', 'Could not discover or register with the MCP OAuth issuer')
  }
  const key = attemptPrefix + state
  const attempt: OAuthAttempt = { ...registration, connectionId: row.id, revision: row.revision, browserBinding, verifier: authorization.codeVerifier }
  await env.DB.prepare("DELETE FROM server_settings WHERE key LIKE ? AND updated_at < ?")
    .bind(attemptPrefix + '%', new Date(Date.now() - attemptLifetime).toISOString()).run()
  await writeServerSetting(env.DB, key, JSON.stringify(await encryptSecret(secret, key, JSON.stringify(attempt))))
  return { authorizationUrl: authorization.authorizationUrl.href }
}

function updatedCredential(registration: ClientRegistration, tokens: OAuthTokens, previousScope?: string): OAuthCredential {
  if (tokens.token_type.toLowerCase() !== 'bearer' || !tokenPattern.test(tokens.access_token) || tokens.access_token.length > 8192) {
    fail(502, 'mcp_oauth_token', 'The OAuth issuer did not return a usable bearer token')
  }
  const scopeCeiling = scopeList(previousScope ?? registration.requestedScope)
  const grantedScope = tokens.scope ?? previousScope ?? registration.requestedScope
  if (scopeCeiling.length && scopeList(grantedScope).some(scope => !scopeCeiling.includes(scope))) {
    fail(409, 'mcp_credentials', 'The OAuth issuer returned broader permissions than requested')
  }
  const expiresAt = tokens.expires_in === undefined ? null : Date.now() + tokens.expires_in * 1000
  if (expiresAt !== null && !Number.isFinite(new Date(expiresAt).getTime())) {
    fail(502, 'mcp_oauth_token', 'The OAuth issuer returned an invalid token expiry')
  }
  const { metadata, clientId, resource, redirectUri, requestedScope } = registration
  return {
    metadata, clientId, resource, redirectUri, requestedScope, grantedScope,
    accessToken: tokens.access_token,
    refreshToken: tokens.refresh_token,
    expiresAt,
  }
}

export async function exchangeMcpOAuth(env: ZugoidEnv, row: ConnectionVersion, browserBinding: string, callback: URL) {
  const state = callback.searchParams.get('state') ?? ''
  if (!/^[\w-]{43}$/u.test(state) || callback.searchParams.getAll('state').length !== 1) {
    fail(400, 'mcp_oauth_state', 'Start the MCP sign-in again')
  }
  const key = attemptPrefix + state
  const secret = encryptionKey(env)
  const pending = await readServerSetting(env.DB, key)
  if (!pending) fail(400, 'mcp_oauth_state', 'MCP sign-in expired or was already used')
  const attempt = JSON.parse(await decryptSecret(secret, key, JSON.parse(pending) as EncryptedSecret)) as OAuthAttempt
  if (attempt.browserBinding !== browserBinding || attempt.connectionId !== row.id || attempt.revision !== row.revision
    || attempt.resource !== row.endpoint || attempt.redirectUri !== callback.origin + callback.pathname) {
    fail(403, 'mcp_oauth_state', 'MCP sign-in does not match this connection or browser session')
  }
  const claimed = await env.DB.prepare('DELETE FROM server_settings WHERE key=? AND value=? AND updated_at>=? RETURNING key')
    .bind(key, pending, new Date(Date.now() - attemptLifetime).toISOString()).first()
  if (!claimed) fail(400, 'mcp_oauth_state', 'MCP sign-in expired or was already used')
  if (callback.searchParams.has('error')) return 'declined'
  const code = callback.searchParams.get('code')
  if (!code || callback.searchParams.getAll('code').length !== 1 || callback.searchParams.getAll('iss').length > 1) {
    fail(400, 'mcp_oauth_code', 'The OAuth issuer did not return a valid authorization code')
  }

  const { metadata, clientId, resource, redirectUri, verifier } = attempt
  let credentials: OAuthCredential
  try {
    credentials = updatedCredential(attempt, await exchangeAuthorization(metadata.issuer, {
      metadata, clientInformation: { client_id: clientId, token_endpoint_auth_method: 'none' },
      authorizationCode: code, codeVerifier: verifier, redirectUri, resource,
      iss: callback.searchParams.get('iss') ?? undefined,
      fetchFn: oauthFetch(new URL(metadata.issuer).origin, callback.origin, AbortSignal.timeout(12_000)),
    }))
  } catch (error) {
    if (oauthFailureCode(error)) throw error
    fail(409, 'mcp_oauth_exchange', 'The MCP sign-in could not be completed. Connect again.')
  }
  return credentials
}

export async function finishMcpOAuth(env: ZugoidEnv, row: ConnectionVersion, browserBinding: string, callback: URL) {
  const credentials = await exchangeMcpOAuth(env, row, browserBinding, callback)
  if (credentials === 'declined') return credentials
  const { resource } = credentials
  const saved = JSON.stringify(await encryptSecret(encryptionKey(env), credentialScope(row), JSON.stringify(credentials)))
  const updated = await env.DB.prepare(`UPDATE mcp_outbound_connections SET auth_kind='oauth',credential_json=?,credential_expires_at=?,
    enabled=0,tools_json='[]',checked_at=NULL,last_error=NULL,revision=revision+1,updated_at=?
    WHERE id=? AND server_id=? AND revision=? AND endpoint=? RETURNING id`)
    .bind(saved, isoExpiry(credentials), nowIso(), row.id, row.serverId, row.revision, resource).first()
  if (!updated) fail(409, 'mcp_changed', 'Connection changed during MCP sign-in. Connect again.')
  return 'connected'
}

function readOAuthCredential(env: ZugoidEnv, row: ConnectionVersion, stored: string): Promise<OAuthCredential> {
  return decryptSecret(encryptionKey(env), credentialScope(row), JSON.parse(stored) as EncryptedSecret).then(value => JSON.parse(value) as OAuthCredential)
}

function isoExpiry(credential: OAuthCredential) {
  return credential.expiresAt === null ? null : new Date(credential.expiresAt).toISOString()
}

export function oauthFailureCode(error: unknown) {
  return (error as { data?: { error?: { code?: string } } } | null)?.data?.error?.code
}

export async function mcpOAuthAccessToken(env: ZugoidEnv, row: ConnectionVersion, stored: string, signal?: AbortSignal) {
  let auth = await readOAuthCredential(env, row, stored)
  if (auth.expiresAt === null || auth.expiresAt > Date.now() + refreshLeadTime) return auth.accessToken
  if (!auth.refreshToken) {
    if (auth.expiresAt > Date.now()) return auth.accessToken
    fail(409, 'mcp_credentials', 'OAuth access expired. Reconnect this MCP source.')
  }

  // D1 serializes refresh across Workers and Runs, since the issuer may rotate a refresh token on use.
  signal?.throwIfAborted()
  const lockKey = 'mcp.outbound.oauth.refresh.' + row.id
  const lease = randomState()
  const now = Date.now()
  const locked = await env.DB.prepare(`INSERT INTO server_settings(key,value,updated_at) VALUES (?,?,?)
    ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at
    WHERE server_settings.updated_at<? RETURNING key`)
    .bind(lockKey, lease, new Date(now).toISOString(), new Date(now - 30_000).toISOString()).first()
  const currentCredential = async () => {
    const current = await env.DB.prepare("SELECT credential_json AS value FROM mcp_outbound_connections WHERE id=? AND server_id=? AND revision=? AND auth_kind='oauth'")
      .bind(row.id, row.serverId, row.revision).first<{ value: string }>()
    if (!current?.value) fail(409, 'mcp_changed', 'MCP connection changed')
    return current.value
  }
  if (!locked) {
    // Another caller may already be rotating the grant. Wait briefly for its committed token.
    for (const delay of [100, 250, 500]) {
      await new Promise(resolve => setTimeout(resolve, delay))
      signal?.throwIfAborted()
      const current = await currentCredential()
      if (current !== stored) return (await readOAuthCredential(env, row, current)).accessToken
    }
    fail(503, 'mcp_oauth_busy', 'The MCP OAuth token is being renewed. Try again shortly.')
  }
  try {
    const current = await currentCredential()
    if (current !== stored) {
      stored = current
      auth = await readOAuthCredential(env, row, stored)
      if (auth.expiresAt === null || auth.expiresAt > Date.now() + refreshLeadTime) return auth.accessToken
    }
    if (!auth.refreshToken) fail(409, 'mcp_credentials', 'OAuth access expired. Reconnect this MCP source.')
    const localOrigin = new URL(auth.redirectUri).origin
    // A cancelled Run cannot interrupt a connection-wide refresh after the issuer rotates the token.
    const tokenSignal = AbortSignal.timeout(12_000)
    let tokens: OAuthTokens
    try {
      tokens = await refreshAuthorization(auth.metadata.issuer, {
        metadata: auth.metadata,
        clientInformation: { client_id: auth.clientId, token_endpoint_auth_method: 'none' },
        refreshToken: auth.refreshToken, resource: auth.resource,
        fetchFn: oauthFetch(new URL(auth.metadata.issuer).origin, localOrigin, tokenSignal),
      })
    } catch (error) {
      if (error instanceof OAuthError && ['invalid_grant', 'invalid_client'].includes(error.code)) {
        fail(409, 'mcp_credentials', 'OAuth access was revoked or expired. Reconnect this MCP source.')
      }
      if (auth.expiresAt !== null && auth.expiresAt > Date.now() && !signal?.aborted) return auth.accessToken
      fail(503, 'mcp_oauth_unavailable', 'The MCP OAuth issuer could not renew the token. Try again shortly.')
    }
    const renewed = updatedCredential(auth, tokens, auth.grantedScope)
    const encrypted = JSON.stringify(await encryptSecret(encryptionKey(env), credentialScope(row), JSON.stringify(renewed)))
    // A configuration edit can change the Run revision without replacing the OAuth grant.
    const updated = await env.DB.prepare("UPDATE mcp_outbound_connections SET credential_json=?,credential_expires_at=? WHERE id=? AND server_id=? AND auth_kind='oauth' AND credential_json=? RETURNING revision")
      .bind(encrypted, isoExpiry(renewed), row.id, row.serverId, stored).first<{ revision: number }>()
    if (updated?.revision !== row.revision) fail(409, 'mcp_changed', 'MCP connection changed during renewal')
    return renewed.accessToken
  } finally {
    await env.DB.prepare('DELETE FROM server_settings WHERE key=? AND value=?').bind(lockKey, lease).run()
  }
}
