// Exercise the real HTTP routes and MCP transport with a remote workshop double.
import assert from 'node:assert/strict'
import { encryptSecret } from '../shared/encrypted-secret.ts'

const token = 'us1.' + crypto.randomUUID() + '.9999999999.' + 'd'.repeat(64)
const id = 'm' + 'a'.repeat(14)
let head
export async function workshop(request) {
  if (request.url !== 'https://dev.unot.app/mcp/games' || request.headers.get('Authorization') !== 'Bearer ' + token) return
  assert.equal(request.headers.get('X-Zugoid-Apps'), '2')
  const rpc = await request.json()
  if (!('id' in rpc)) return new Response(null, { status: 202 })
  const reply = result => Response.json({ jsonrpc: '2.0', result, id: rpc.id })
  if (rpc.method === 'initialize') return reply({ protocolVersion: rpc.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'Workshop', version: '1' } })
  const { name, arguments: args } = rpc.params
  const result = structuredContent => reply({ content: [{ type: 'text', text: JSON.stringify(structuredContent) }], structuredContent })
  if (name === 'game_sdk') return result({ files: head?.files ?? {} })
  if (name === 'read_draft') {
    assert.equal(args.id, id)
    if (args.version) assert.equal(args.version, head.version)
    return result(head)
  }
  if (name === 'create_draft') {
    assert.deepEqual(Object.keys(args).sort(), ['appId', 'files', 'format', 'title'])
    assert.match(args.appId, /^[a-f0-9-]{36}$/)
    head = { ...args, id, version: 1 }
  } else {
    assert.equal(name, 'save_draft')
    assert.equal(args.id, id)
    assert.equal(args.baseVersion, head.version)
    assert.deepEqual(Object.keys(args.files), ['server.ts'])
    head = { ...head, version: head.version + 1, title: args.card.title, files: { ...head.files, ...args.files } }
  }
  head.playUrl = 'https://dev.unot.app/join#' + id + '.' + head.version + '.' + 'a'.repeat(24)
  head.expiresAt = new Date(Date.now() + 86400000).toISOString()
  return result(head)
}

export async function publishGame(api, server, gadget, pkg, db) {
  const base = '/api/gadgets/' + gadget.id
  const owner = (await db.prepare('SELECT owner_id FROM server').first()).owner_id
  const connection = crypto.randomUUID()
  const grant = await encryptSecret(('studio-server-secret-').repeat(4), 'outbound-mcp:' + server + ':' + connection, token)
  await db.prepare(`INSERT INTO mcp_outbound_connections(id,server_id,owner_id,created_by,name,provider_id,auth_kind,enabled,tool_names_json,credential_json,credential_expires_at,created_at,updated_at)
    VALUES(?,?,?,?,'Unot Studio Games','unot-dev-games','bearer',1,?,?,?,datetime('now'),datetime('now'))`)
    .bind(connection, server, owner, owner, JSON.stringify(['game_sdk', 'read_draft', 'save_draft']), JSON.stringify(grant), new Date(Date.now() + 60000).toISOString()).run()
  const post = async (path, body, expected = 200) => (await api('alpha', base + path, { method: 'POST', body, expected })).payload
  assert.equal((await post('/unot', { action: 'status' })).connected, true)
  await post('/unot', { action: 'connect' }, 400)
  const publish = (revision, expected) => post('/publish', { revision, unot: true }, expected)
  const first = (await publish(2)).gadget
  assert.equal(first.draftSpec.release.playUrl, head.playUrl)
  assert.deepEqual((await api('alpha', base + '/package?version=1')).payload, pkg)
  assert.equal((await api('alpha', base + '/runtime')).payload.spec.release.playUrl, head.playUrl)
  const update = structuredClone(pkg)
  update.unot.title = 'Updated'
  update.unot.files['server.ts'] += '\n// second build'
  const staged = (await post('/package', { revision: first.draftRevision, package: update })).gadget
  assert.equal(staged.draftSpec.release.playUrl, undefined)
  const second = (await publish(staged.draftRevision)).gadget
  assert.deepEqual(second.draftSpec.release.match, { id, version: 2 })
  await publish(second.draftRevision)
  assert.equal(head.version, 2)
  head.version++
  head.title = 'External edit'
  await publish(second.draftRevision + 1, 409)
  const imported = await post('/unot', { action: 'load', id, revision: second.draftRevision + 1 })
  assert.equal(imported.gadget.draftSpec.release.match.version, 3)
  assert.equal((await api('alpha', base + '/package')).payload.unot.title, head.title)
  console.log('PASS: Apps to Unot, verified private builds, changed files, retries, conflicts, import')
}
