import { testPortableApps } from './test-app-packages.mjs'
// Exercise the normal development launcher with a disposable state directory.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { writeFile, unlink } from 'node:fs/promises'
import { resolve } from 'node:path'
import { localStackFixture } from './local-stack-fixture.mjs'
import WebSocket from 'ws'

const root = resolve(import.meta.dirname, '..')
const fixture = await localStackFixture()
const { origin } = fixture
const runId = randomBytes(6).toString('hex')
const cookies = {}
async function api(path, { actor = 'owner', method = 'GET', body, expected = 200 } = {}) {
  const response = await fetch(origin + path, {
    method,
    signal: AbortSignal.timeout(15000),
    headers: { Origin: origin, Cookie: cookies[actor] || '', ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  })
  for (const cookie of response.headers.getSetCookie()) if (cookie.includes('session_token=')) cookies[actor] = cookie.split(';')[0]
  assert.equal(response.status, expected, `${method} ${path}: ${await response.clone().text()}`)
  return response
}
async function until(check, label, timeoutMs = 120000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    try { if (await check()) return Date.now() - started } catch { /* A deployment can be moving. */ }
    await new Promise(resolve => setTimeout(resolve, 500))
  }
  throw new Error(`Timed out: ${label}`)
}
const routePath = `/api/__local_reload_${runId}`
const routeFile = resolve(root, `server/api/__local_reload_${runId}.get.ts`)
let socket
try {
  await fixture.start()
  console.log(`Verifying local Server at ${origin}`)
  const client = await api('/setup')
  assert.match(client.headers.get('content-type'), /text\/html/)
  assert.match(await client.text(), /id="__nuxt"/)
  const discovery = await (await api('/.well-known/zugoid')).json()
  assert.equal(discovery.ready, false)
  const password = randomBytes(24).toString('hex')
  await api('/api/setup/owner', { method: 'POST', body: { token: fixture.setupToken, username: 'owner', name: 'Acceptance owner', password } })
  const verifyApps = await testPortableApps(async (_, path, options) => ({ payload: await (await api(path, options)).json() }), discovery.id)
  const home = await (await api('/api/server')).json()
  const channels = await (await api(`/api/servers/${home.server.id}/channels`)).json()
  const general = channels.channels.find(channel => channel.name === 'general')
  assert.ok(general)
  const invite = await (await api(`/api/servers/${discovery.id}/invites`, { method: 'POST', body: { maxUses: 2 } })).json()
  await api('/api/auth/signup', { actor: 'member', method: 'POST', body: { username: 'member', name: 'Acceptance member', password, inviteCode: invite.invite.code, accepted: true } })
  await api(`/api/invites/${invite.invite.code}/accept`, { actor: 'member', method: 'POST', body: {} })
  const ticket = await (await api('/api/auth/ws-token', { actor: 'member', method: 'POST', body: {} })).json()
  socket = new WebSocket(origin.replace('http:', 'ws:') + `/ws/channel/${general.id}`)
  const events = []
  socket.on('message', data => events.push(JSON.parse(data.toString())))
  await new Promise((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject) })
  socket.send(JSON.stringify({ t: 'auth', token: ticket.token }))
  await until(() => events.some(event => event.t === 'hello'), 'WebSocket authentication through the gateway')
  const sent = await (await api(`/api/channels/${general.id}/messages`, { actor: 'member', method: 'POST', body: { content: 'Persistent workerd acceptance message' } })).json()
  await until(() => events.some(event => event.t === 'message'), 'realtime message fanout')
  const form = new FormData()
  form.append('file', new File(['persistent private file'], 'acceptance.txt', { type: 'text/plain' }))
  const uploaded = await fetch(origin + `/api/channels/${general.id}/attachments`, { method: 'POST', headers: { Origin: origin, Cookie: cookies.owner }, body: form })
  assert.equal(uploaded.status, 200, await uploaded.clone().text())
  const attachment = (await uploaded.json()).attachment
  await api('/api/files/' + attachment.id, { actor: 'anonymous', expected: 401 })
  assert.equal(await (await api('/api/files/' + attachment.id)).text(), 'persistent private file')
  console.log('PASS: Client, owner claim, invite/member, message, file authorization and realtime through the gateway')

  socket?.close()
  socket = null
  await writeFile(routeFile, "export default defineEventHandler(() => ({ marker: 'first' }))\n", { flag: 'wx' })
  await until(async () => (await (await api(routePath)).json()).marker === 'first', 'new backend route', 300000)
  await writeFile(routeFile, 'export default defineEventHandler(() => { syntax error\n')
  await new Promise(resolve => setTimeout(resolve, 3000))
  assert.equal((await (await api(routePath)).json()).marker, 'first', 'A failed build must retain the running deployment')
  await writeFile(routeFile, "export default defineEventHandler(() => ({ marker: 'second' }))\n")
  // A failed transform can require rebuilding the entire Pi graph rather than a warm incremental edit.
  const repairedMs = await until(async () => (await (await api(routePath)).json()).marker === 'second', 'repaired backend build', 300000)
  console.log(`PASS: repaired backend build in ${Math.round(repairedMs / 1000)}s`)
  assert.equal((await (await api('/.well-known/zugoid')).json()).id, discovery.id)
  assert.equal(await (await api('/api/files/' + attachment.id)).text(), 'persistent private file')
  await fixture.stop()
  await fixture.start()
  await until(async () => (await fetch(origin + '/api/setup/health')).ok, 'restart health')
  assert.equal((await (await api('/.well-known/zugoid')).json()).id, discovery.id)
  await verifyApps()
  const messages = await (await api(`/api/channels/${general.id}/messages`)).json()
  assert.ok(messages.messages.some(message => message.id === sent.message.id))
  assert.equal(await (await api('/api/files/' + attachment.id)).text(), 'persistent private file')
  await until(async () => (await (await api('/.well-known/zugoid')).json()).ready === true, 'claimed state after restart')
  console.log('PASS: added/edited backend route, failed-build recovery, UUID/session/message/file persistence and launcher restart')
} catch (error) {
  console.error(fixture.logs())
  throw error
} finally {
  socket?.terminate()
  await unlink(routeFile).catch(() => {})
  await fixture.dispose()
}
