import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { hashPassword } from '../../server/utils/password'
import { createAuth } from '../../server/utils/better-auth'
import { INIT_SQL } from '../../server/utils/db'
import { createMcpConnection, hashMcpToken, listMcpConnections, mcpConsentSubjects, revokeMcpConnection } from '../../server/utils/mcp-oauth'
import { authenticateMcpRequest, requireMcpAccess } from '../../server/utils/mcp-access'
import { serveMcpRequest } from '../../server/utils/mcp-server'
import { completeMcpConnectionOAuth, mcpConnections, mcpRunTools, refreshMcpConnection, saveMcpConnection, startMcpConnectionOAuth } from '../../server/utils/outbound-mcp'
import { ids, mcpFixture } from '../helpers/outbound-mcp'
import { Permission } from '../../shared/permissions'
import type { AuthRuntimeConfig } from '../../server/utils/auth-config'
import type { ZugoidEnv } from '../../workers/env'
import type { McpScope } from '../../shared/mcp'

const origin = 'https://community.example'
const resource = `${origin}/mcp`
let sqlite: DatabaseSync
let env: ZugoidEnv
let ownerId: string
let cookie: string
let clientId: string

function d1(database: DatabaseSync): D1Database {
  return {
    prepare(sql: string) {
      let values: SQLInputValue[] = []
      const statement = {
        bind(...next: SQLInputValue[]) { values = next; return statement },
        async first<T>() { return (database.prepare(sql).get(...values) as T | undefined) ?? null },
        async all<T>() { return { results: database.prepare(sql).all(...values) as T[], success: true, meta: {} } },
        async raw() {
          const query = database.prepare(sql)
          query.setReturnArrays(true)
          return query.all(...values)
        },
        async run() { const query = database.prepare(sql); return query.columns().length ? { success: true, results: query.all(...values), meta: { changes: 0 } } : { success: true, meta: query.run(...values) } },
      }
      return statement
    },
    async batch(statements: Array<{ run: () => Promise<unknown> }>) { return Promise.all(statements.map(statement => statement.run())) },
  } as unknown as D1Database
}

const config: AuthRuntimeConfig = {
  mode: 'builtin', registrationMode: 'open',
  enabled: { password: true, github: false, google: false, linkedin: false, twitter: false, turnstile: false },
  credentials: {}, email: { binding: false, from: null, fromName: null, senderManagedByDeployment: false, verificationReady: false },
}
const auth = (connectionId?: string) => createAuth(env, origin, undefined, config, connectionId, true)

async function call(path: string, options: { method?: string; body?: unknown; form?: URLSearchParams; cookie?: string; connectionId?: string } = {}) {
  const engine = await auth(options.connectionId)
  return engine.handler(new Request(`${origin}/api/auth${path}`, {
    method: options.method || (options.body || options.form ? 'POST' : 'GET'),
    headers: {
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...(options.form ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
      ...(options.cookie ? { Cookie: options.cookie } : {}),
    },
    body: options.form?.toString() || (options.body ? JSON.stringify(options.body) : undefined),
  }))
}

beforeEach(async () => {
  sqlite = new DatabaseSync(':memory:')
  sqlite.exec('PRAGMA foreign_keys=ON')
  sqlite.exec(INIT_SQL)
  sqlite.exec("INSERT INTO server_identity(singleton,id) VALUES (1,'00000000-0000-4000-8000-000000000001')")
  env = { DB: d1(sqlite), PUBLIC_ORIGIN: origin, AUTH_SECRET: 'test-only-secret-that-is-at-least-32-characters' } as ZugoidEnv
  ownerId = 'owner-account'
  sqlite.prepare("INSERT INTO auth_users (id,name,email,username) VALUES (?,'Owner','owner@example.com','owner')").run(ownerId)
  sqlite.prepare("INSERT INTO auth_accounts (id,account_id,provider_id,user_id,password,created_at,updated_at) VALUES ('owner-credential',?,'credential',?,?,0,0)").run(ownerId, ownerId, await hashPassword('TestPassword123456!'))
  const response = await call('/sign-in/email', { body: { email: 'owner@example.com', password: 'TestPassword123456!' } })
  expect(response.status, await response.clone().text()).toBe(200)
  cookie = response.headers.getSetCookie().map(value => value.split(';')[0]).join('; ')
  sqlite.prepare("INSERT INTO roles (id,key,name,permissions_bitmask) VALUES ('owner-role','custom:owner-test','Owner',0), ('member-role','custom:member-test','Member',?), ('agent-role','custom:agent-test','Agent',?)")
    .run(Permission.manageTasks | Permission.mcpConnect, Permission.manageTasks | Permission.manageDatabases | Permission.mcpConnect)
  sqlite.prepare("INSERT INTO users (id,display_name,status,role_id,joined_at) VALUES (?,'Owner','active','owner-role','2026-10-21'), ('other-human','Other','active','member-role','2026-10-21')").run(ownerId)
  sqlite.exec("INSERT INTO users (id,kind,display_name,status,role_id,joined_at) VALUES ('agent-member','agent','Builder','active','agent-role','2026-10-21')")
  sqlite.prepare("INSERT INTO server (id,name,owner_id) VALUES ('00000000-0000-4000-8000-000000000001','Zugoid',?)").run(ownerId)
  const registration = await call('/oauth2/register', { body: {
    client_name: 'Test client', redirect_uris: ['http://127.0.0.1/callback'],
    token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'],
  } })
  expect(registration.status, await registration.clone().text()).toBe(201)
  clientId = (await registration.json()).client_id
})

afterEach(() => sqlite.close())

async function authorization(subjectId = ownerId, scopes: McpScope[] = ['tasks:read'], options: { resource?: string; accept?: boolean } = {}) {
  const verifier = 'a'.repeat(64)
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)))
  const challenge = Buffer.from(digest).toString('base64url')
  const query = new URLSearchParams({ client_id: clientId, response_type: 'code', redirect_uri: 'http://127.0.0.1:4567/callback',
    scope: [...scopes, 'offline_access'].join(' '), resource: options.resource || resource,
    state: 'client-state', code_challenge: challenge, code_challenge_method: 'S256' })
  const response = await call(`/oauth2/authorize?${query}`, { cookie })
  expect(response.status, await response.clone().text()).toBe(302)
  const location = new URL(response.headers.get('location')!, origin)
  if (options.resource) return { location, verifier, connectionId: '', callback: location }
  expect(location.pathname).toBe('/mcp/authorize')
  const connectionId = options.accept === false ? undefined : await createMcpConnection(env, { createdBy: ownerId, subjectId, clientId, resource, scopes })
  const consent = await call('/oauth2/consent', { cookie, connectionId, body: { accept: options.accept !== false, oauth_query: location.search.slice(1), scope: [...scopes, 'offline_access'].join(' ') } })
  expect(consent.status, await consent.clone().text()).toBe(200)
  const callback = new URL((await consent.json()).url)
  expect(callback.searchParams.get('state')).toBe('client-state')
  expect(callback.searchParams.get('iss')).toBe(`${origin}/api/auth`)
  return { location, verifier, connectionId: connectionId || '', callback }
}

async function exchange(code: string, verifier: string, extra: Record<string, string> = {}) {
  return call('/oauth2/token', { form: new URLSearchParams({ grant_type: 'authorization_code', client_id: clientId,
    redirect_uri: 'http://127.0.0.1:4567/callback', code, code_verifier: verifier, resource, ...extra }) })
}

async function connect(subjectId = ownerId, scopes: McpScope[] = ['tasks:read']) {
  const grant = await authorization(subjectId, scopes)
  expect(grant.callback.searchParams.has('code'), grant.callback.toString()).toBe(true)
  const response = await exchange(grant.callback.searchParams.get('code')!, grant.verifier)
  expect(response.status, await response.clone().text()).toBe(200)
  return { ...grant, tokens: await response.json() as { access_token: string; refresh_token: string; scope: string } }
}

const principal = (token: string, endpoint = resource) => authenticateMcpRequest(env, new Request(endpoint, { headers: { Authorization: `Bearer ${token}` } }), undefined, endpoint)

describe('MCP OAuth with the installed provider and real SQL storage', () => {
  it('grants explicit chat scopes without Task/Data authority and never expands an older connection', async () => {
    sqlite.prepare("UPDATE roles SET permissions_bitmask=? WHERE id='member-role'").run(Permission.mcpConnect)
    expect((await mcpConsentSubjects(env, 'other-human'))[0]?.scopes).toEqual(['messages:read', 'messages:write'])
    const old = await connect()
    const oldPrincipal = await principal(old.tokens.access_token)
    expect(() => requireMcpAccess(oldPrincipal!, 'messages:read')).toThrow('messages:read scope')
    const expanded = await call('/oauth2/token', { form: new URLSearchParams({ grant_type: 'refresh_token', client_id: clientId,
      refresh_token: old.tokens.refresh_token, resource, scope: 'tasks:read messages:read' }) })
    expect(expanded.status).toBe(400)
    const chat = await connect(ownerId, ['messages:read'])
    const member = await principal(chat.tokens.access_token)
    expect(() => requireMcpAccess(member!, 'messages:read')).not.toThrow()
    expect(() => requireMcpAccess(member!, 'messages:write')).toThrow('messages:write scope')
  })

  it('discovers PKCE, native DCR and scoped user access, then rotates refresh credentials', async () => {
    const metadata = await (await auth()).api.getOAuthServerConfig()
    expect(metadata).toMatchObject({ issuer: `${origin}/api/auth`, code_challenge_methods_supported: ['S256'], grant_types_supported: ['authorization_code', 'refresh_token'] })
    const { tokens } = await connect()
    expect(tokens.access_token).toMatch(/^zugoid_at_/)
    expect(tokens.refresh_token).toMatch(/^zugoid_rt_/)
    expect(await principal(tokens.access_token)).toMatchObject({ userId: ownerId, isOwner: true, scopes: ['tasks:read'] })
    const stored = sqlite.prepare('SELECT token FROM auth_oauth_access_token').get()!.token
    expect(stored).toBe(await hashMcpToken(tokens.access_token.slice('zugoid_at_'.length)))
    const refreshed = await call('/oauth2/token', { form: new URLSearchParams({ grant_type: 'refresh_token', client_id: clientId, refresh_token: tokens.refresh_token, resource }) })
    expect(refreshed.status, await refreshed.clone().text()).toBe(200)
    const next = await refreshed.json()
    expect(next.refresh_token).not.toBe(tokens.refresh_token)
    expect(await principal(next.access_token)).toMatchObject({ userId: ownerId })
    const replay = await call('/oauth2/token', { form: new URLSearchParams({ grant_type: 'refresh_token', client_id: clientId, refresh_token: tokens.refresh_token, resource }) })
    expect(replay.status).toBe(400)
    expect(await principal(next.access_token)).toBeNull()
  })

  it('connects one Zugoid Server to another with OAuth and renews a token during an Agent Run', async () => {
    const broker = mcpFixture()
    const local = 'https://broker.example'
    const session = 'broker-browser-session'
    const tokenRequests: string[] = []
    try {
      sqlite.prepare("INSERT INTO channels(id,name,type,visibility) VALUES ('general','general','text','server')").run()
      vi.stubGlobal('fetch', vi.fn(async (input: string | URL, init?: RequestInit) => {
        const url = new URL(input)
        expect(url.origin).toBe(origin)
        const headers = new Headers(init?.headers)
        expect(headers.has('cookie')).toBe(false)
        expect(init?.redirect).toBe('manual')
        switch (url.pathname) {
          case '/.well-known/oauth-protected-resource/mcp':
            return Response.json({ resource, authorization_servers: [origin + '/api/auth'], scopes_supported: ['messages:read', 'messages:write', 'offline_access'] })
          case '/.well-known/oauth-authorization-server/api/auth':
            return Response.json(await (await auth()).api.getOAuthServerConfig())
          case '/api/auth/oauth2/register':
            return call('/oauth2/register', { body: JSON.parse(String(init?.body)) })
          case '/api/auth/oauth2/token': {
            const form = new URLSearchParams(String(init?.body))
            expect(form.getAll('resource')).toEqual([resource])
            const grant = form.get('grant_type')!
            tokenRequests.push(grant)
            if (grant === 'refresh_token') await new Promise(resolve => setTimeout(resolve, 150))
            return call('/oauth2/token', { form })
          }
          case '/mcp': {
            headers.set('host', url.host)
            const request = new Request(url, { ...init, headers })
            const actor = await authenticateMcpRequest(env, request, undefined, resource)
            if (actor) return serveMcpRequest(request, { env, principal: actor, schedule: () => {}, origin })
            return new Response(null, { status: 401, headers: { 'WWW-Authenticate': `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp"` } })
          }
          default:
            throw new Error('Unexpected OAuth request path: ' + url.pathname)
        }
      }))

      const owner = await broker.actor()
      const input = broker.input({ providerId: 'custom', endpoint: resource, toolNames: [] })
      const connection = await saveMcpConnection(broker.env, owner, input, undefined, local)
      const redirect = `${local}/api/servers/${ids.server}/tool-connections/${connection.id}/oauth/callback`
      await expect(startMcpConnectionOAuth(broker.env, await broker.actor(ids.member), connection.id, session, redirect, { scopes: 'messages:read' })).rejects.toMatchObject({ statusCode: 404 })
      const started = await startMcpConnectionOAuth(broker.env, owner, connection.id, session, redirect, { scopes: 'messages:read' })
      const authorization = new URL(started.authorizationUrl)
      expect(authorization.searchParams.getAll('resource')).toEqual([resource])
      expect(authorization.searchParams.get('scope')).toBe('messages:read offline_access')
      expect(authorization.searchParams.get('code_challenge_method')).toBe('S256')
      const authorize = await call(`/oauth2/authorize${authorization.search}`, { cookie })
      const consentUrl = new URL(authorize.headers.get('location')!, origin)
      expect(consentUrl.pathname).toBe('/mcp/authorize')
      const inbound = await createMcpConnection(env, { createdBy: ownerId, subjectId: ownerId,
        clientId: authorization.searchParams.get('client_id')!, resource, scopes: ['messages:read'] })
      const consent = await call('/oauth2/consent', { cookie, connectionId: inbound, body: {
        accept: true, oauth_query: consentUrl.search.slice(1), scope: 'messages:read offline_access',
      } })
      expect(consent.status, await consent.clone().text()).toBe(200)
      const callback = new URL((await consent.json()).url)
      expect(callback.searchParams.has('code')).toBe(true)
      await expect(completeMcpConnectionOAuth(broker.env, owner, connection.id, 'other-browser', callback)).rejects.toMatchObject({ statusCode: 403 })
      expect(tokenRequests).toEqual([])
      await expect(completeMcpConnectionOAuth(broker.env, owner, connection.id, session, callback)).resolves.toBe('connected')
      await expect(completeMcpConnectionOAuth(broker.env, owner, connection.id, session, callback)).rejects.toMatchObject({ statusCode: 400 })
      const catalog = await refreshMcpConnection(broker.env, owner, connection.id, local)
      expect(catalog.connection).toMatchObject({ authKind: 'oauth', enabled: false, hasCredential: true })
      expect(catalog.connection.tools.map(tool => tool.remoteName)).toContain('list_channels')
      expect(catalog.connection.tools.map(tool => tool.remoteName)).not.toContain('send_message')
      const live = await saveMcpConnection(broker.env, owner, { ...input, toolNames: ['list_channels'], enabled: true }, connection.id, local)
      expect(JSON.stringify(live)).not.toMatch(/zugoid_at_|zugoid_rt_|ciphertext/)

      const callAgent = async () => {
        const run = await broker.run()
        const adapters = await mcpRunTools(broker.env, run.authorization, run.run, undefined, async () => run.authorization)
        expect(adapters.map(adapter => adapter.tool.provenance?.remoteName)).toEqual(['list_channels'])
        return adapters[0]!.execute({ name: 'general', limit: 3 })
      }
      await expect(callAgent()).resolves.toMatchObject({ tool: 'list_channels', content: [expect.objectContaining({ text: expect.stringContaining('"name": "general"') })] })
      const original = broker.db.prepare('SELECT credential_json AS secret,revision FROM mcp_outbound_connections').get()
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(Date.now() + 16 * 60_000)
      const concurrentCalls = await Promise.all([callAgent(), callAgent()])
      expect(concurrentCalls).toEqual([expect.objectContaining({ tool: 'list_channels' }), expect.objectContaining({ tool: 'list_channels' })])
      const renewed = broker.db.prepare('SELECT credential_json AS secret,revision FROM mcp_outbound_connections').get()
      expect(renewed?.secret).not.toBe(original?.secret)
      expect(renewed?.revision).toBe(original?.revision)
      expect(tokenRequests).toEqual(['authorization_code', 'refresh_token'])

      expect(await revokeMcpConnection(env, inbound, ownerId)).toBe(true)
      vi.setSystemTime(Date.now() + 16 * 60_000)
      await expect(callAgent()).rejects.toMatchObject({ statusCode: 409 })
      expect((await mcpConnections(broker.env, owner)).connections[0]).toMatchObject({ enabled: false, lastError: 'credentials_rejected' })
    } finally {
      vi.useRealTimers()
      vi.unstubAllGlobals()
      broker.db.close()
    }
  }, 30_000)

  it('binds Agent authorship, client and delegator; current role and scopes cap every call', async () => {
    const { tokens } = await connect('agent-member', ['documents:read'])
    const agent = await principal(tokens.access_token)
    expect(agent).toMatchObject({ userId: 'agent-member', delegatedBy: ownerId, authorization: { credential: { clientId } } })
    expect(() => requireMcpAccess(agent!, 'tasks:read')).toThrow('tasks:read scope')
    sqlite.prepare("UPDATE roles SET permissions_bitmask=? WHERE id='agent-role'").run(Permission.mcpConnect)
    const downgraded = await principal(tokens.access_token)
    expect(() => requireMcpAccess(downgraded!, 'documents:read')).toThrow('Agent role')
  })

  it('allows ordinary humans to connect themselves, and never impersonate another human or Agent', async () => {
    expect((await mcpConsentSubjects(env, 'other-human')).map(subject => subject.id)).toEqual(['other-human'])
    await expect(createMcpConnection(env, { createdBy: 'other-human', subjectId: 'agent-member', clientId, resource, scopes: ['tasks:read'] })).rejects.toThrow()
    await expect(createMcpConnection(env, { createdBy: ownerId, subjectId: 'other-human', clientId, resource, scopes: ['tasks:read'] })).rejects.toThrow()
    await expect(createMcpConnection(env, { createdBy: 'other-human', subjectId: 'other-human', clientId, resource, scopes: ['documents:read'] })).rejects.toThrow()
  })

  it('rejects wrong PKCE, code replay and a foreign resource', async () => {
    const grant = await authorization()
    const code = grant.callback.searchParams.get('code')!
    expect((await exchange(code, 'b'.repeat(64))).status).toBe(400)
    const valid = await authorization()
    expect((await exchange(valid.callback.searchParams.get('code')!, valid.verifier)).status).toBe(200)
    expect((await exchange(valid.callback.searchParams.get('code')!, valid.verifier)).status).toBe(400)
    const denied = await authorization(ownerId, ['tasks:read'], { resource: 'https://another.example/mcp' })
    expect(denied.location.searchParams.get('error')).toBe('invalid_target')
  })

  it.each(['human', 'agent', 'delegator'])('blocks issued access, refresh and outstanding codes when the %s loses mcp.connect', async (kind) => {
    if (kind !== 'agent') {
      sqlite.exec("UPDATE server SET owner_id='other-human'")
      sqlite.prepare("UPDATE roles SET permissions_bitmask=? WHERE id='owner-role'").run(Permission.manageAgents | Permission.manageTasks | Permission.mcpConnect)
    }
    const subjectId = kind === 'human' ? ownerId : 'agent-member'
    const active = await connect(subjectId)
    const pending = await authorization(subjectId)
    expect(await principal(active.tokens.access_token)).toMatchObject({ userId: subjectId })
    const roleId = kind === 'agent' ? 'agent-role' : 'owner-role'
    sqlite.prepare('UPDATE roles SET permissions_bitmask=permissions_bitmask & ? WHERE id=?').run(~Permission.mcpConnect, roleId)
    expect(await principal(active.tokens.access_token)).toBeNull()
    const refresh = await call('/oauth2/token', { form: new URLSearchParams({ grant_type: 'refresh_token', client_id: clientId, refresh_token: active.tokens.refresh_token, resource }) })
    expect(refresh.status).toBe(400)
    expect((await exchange(pending.callback.searchParams.get('code')!, pending.verifier)).status).toBe(400)
    await expect(createMcpConnection(env, { createdBy: ownerId, subjectId, clientId, resource, scopes: ['tasks:read'] })).rejects.toThrow('mcp.connect')
    expect((await listMcpConnections(env, ownerId)).some(connection => connection.id === active.connectionId)).toBe(true)
    expect(await revokeMcpConnection(env, active.connectionId, ownerId)).toBe(true)
  })

  it('denies consent without minting tokens and rejects bypass of Member selection', async () => {
    const denied = await authorization(ownerId, ['tasks:read'], { accept: false })
    expect(denied.callback.searchParams.get('error')).toBe('access_denied')
    const bypass = await call('/oauth2/consent', { cookie, body: { accept: true, oauth_query: denied.location.search.slice(1) } })
    expect(bypass.status).toBe(403)
    expect(sqlite.prepare('SELECT count(*) as n FROM auth_oauth_access_token').get()!.n).toBe(0)
  })

  it('revokes access and refresh immediately and denies foreign-server or expired tokens', async () => {
    const { tokens, connectionId } = await connect('agent-member')
    expect(await principal(tokens.access_token, 'https://another.example/mcp')).toBeNull()
    expect(await listMcpConnections(env, 'other-human')).toEqual([])
    expect(await revokeMcpConnection(env, connectionId, 'other-human')).toBe(false)
    expect(await revokeMcpConnection(env, connectionId, ownerId)).toBe(true)
    expect(await principal(tokens.access_token)).toBeNull()
    const refreshed = await call('/oauth2/token', { form: new URLSearchParams({ grant_type: 'refresh_token', client_id: clientId, refresh_token: tokens.refresh_token, resource }) })
    expect(refreshed.status).toBe(400)
    const another = await connect()
    sqlite.exec('UPDATE auth_oauth_access_token SET expires_at=0')
    expect(await principal(another.tokens.access_token)).toBeNull()
  })

  it('stops Agent credentials when the delegator loses management or either Member is removed', async () => {
    const { tokens } = await connect('agent-member')
    sqlite.prepare("UPDATE server SET owner_id='other-human'").run()
    expect(await principal(tokens.access_token)).toBeNull()
    const refresh = await call('/oauth2/token', { form: new URLSearchParams({ grant_type: 'refresh_token', client_id: clientId, refresh_token: tokens.refresh_token, resource }) })
    expect(refresh.status).toBe(400)
  })

  it('rejects outstanding authorization codes after revocation, and invalidates logout and removed Agents', async () => {
    const pending = await authorization('agent-member')
    expect(await revokeMcpConnection(env, pending.connectionId, ownerId)).toBe(true)
    expect((await exchange(pending.callback.searchParams.get('code')!, pending.verifier)).status).toBe(400)
    const active = await connect('agent-member')
    sqlite.exec("UPDATE users SET status='removed',role_id=NULL,joined_at=NULL WHERE id='agent-member'")
    expect(await principal(active.tokens.access_token)).toBeNull()
    const removedRefresh = await call('/oauth2/token', { form: new URLSearchParams({ grant_type: 'refresh_token', client_id: clientId, refresh_token: active.tokens.refresh_token, resource }) })
    expect(removedRefresh.status).toBe(400)
    const self = await connect()
    sqlite.exec('DELETE FROM auth_sessions')
    expect(await principal(self.tokens.access_token)).toBeNull()
    const logoutRefresh = await call('/oauth2/token', { form: new URLSearchParams({ grant_type: 'refresh_token', client_id: clientId, refresh_token: self.tokens.refresh_token, resource }) })
    expect(logoutRefresh.status).toBe(400)
  })
})
