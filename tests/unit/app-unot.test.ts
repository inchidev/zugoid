import { IncomingMessage, ServerResponse } from 'node:http'
import { Socket } from 'node:net'
import { createHash } from 'node:crypto'
import { createEvent } from 'h3'
import { expect, it, vi } from 'vitest'
import { gameAuth } from '../../server/utils/app-unot-auth'
import { ids, mcpFixture } from '../helpers/outbound-mcp'

it('pins Unot consent to the configured HTTPS host, browser, person and App behind a proxy', async () => {
  const f = mcpFixture()
  f.env.PUBLIC_ORIGIN = 'https://team.example.org'
  const actor = { serverId: ids.server, user: { id: ids.owner }, roleId: ids.ownerRole, authorization: await f.actor() }
  function browser(cookie = '', id = 'game', user = ids.owner) {
    const req = new IncomingMessage(new Socket())
    req.headers.cookie = cookie
    const res = new ServerResponse(req)
    const event = createEvent(req, res)
    event.context.cloudflare = { env: f.env }
    return { auth: gameAuth(event, { ...actor, user: { id: user } }, id, 'main'),
      cookie: (name: string) => res.getHeader('set-cookie')?.toString().split(name + '=')[1]?.split(';')[0] }
  }
  const issuer = 'https://dev.unot.app/'
  const resource = issuer + 'mcp/games'
  const scopes = ['drafts:read', 'drafts:write']
  const internal = new URL('http://team.example.org/api/gadgets/game/unot')
  let challenge = ''
  vi.stubGlobal('fetch', async (input: string | URL | Request, init: RequestInit) => {
    const request = new Request(input, init)
    switch (new URL(request.url).pathname) {
      case '/mcp/games': return new Response(null, { status: 401, headers: { 'WWW-Authenticate': 'Bearer resource_metadata="' + issuer + '.well-known/oauth-protected-resource/mcp/games"' } })
      case '/.well-known/oauth-protected-resource/mcp/games':
        return Response.json({ resource, authorization_servers: [issuer], scopes_supported: scopes })
      case '/.well-known/oauth-authorization-server': return Response.json({ issuer, authorization_endpoint: issuer + 'authorize',
        registration_endpoint: issuer + 'register', token_endpoint: issuer + 'token', response_types_supported: ['code'],
        code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['none'], scopes_supported: scopes })
      case '/register': return Response.json({ ...await request.json() as object, client_id: 'app-test' }, { status: 201 })
      case '/token': {
        const params = new URLSearchParams(await request.text())
        expect(createHash('sha256').update(params.get('code_verifier')!).digest('base64url')).toBe(challenge)
        return Response.json({ access_token: 'only-for-this-app', token_type: 'Bearer', expires_in: 3600 })
      }
      default: throw new Error('Unexpected OAuth request')
    }
  })
  try {
    const first = browser()
    await expect(first.auth.start(new URL('https://unknown.example.org'))).rejects.toMatchObject({ statusCode: 409 })
    const auth = new URL((await first.auth.start(internal)).authorizationUrl)
    expect(auth.searchParams.get('redirect_uri')).toBe('https://team.example.org/api/gadgets/game/unot')
    challenge = auth.searchParams.get('code_challenge')!
    internal.searchParams.set('state', auth.searchParams.get('state')!)
    internal.searchParams.set('code', 'consent')
    const state = 'zugoid-app-unot-state=' + first.cookie('zugoid-app-unot-state')
    const back = browser(state)
    await expect(browser(state, 'other').auth.finish(internal)).rejects.toMatchObject({ statusCode: 403 })
    expect(await back.auth.finish(internal)).toBe(true)
    await expect(browser(state).auth.finish(internal)).rejects.toMatchObject({ statusCode: 400 })
    const value = 'zugoid-app-unot=' + back.cookie('zugoid-app-unot')
    expect(value).not.toContain('only-for-this-app')
    expect(await browser(value).auth.token()).toBe('only-for-this-app')
    expect(await browser(value, 'other').auth.token()).toBeNull()
    expect(await browser(value, 'game', ids.member).auth.token()).toBeNull()
  } finally { f.db.close(); vi.unstubAllGlobals() }
})
