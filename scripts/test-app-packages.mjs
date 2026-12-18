import { gamePackage } from '../examples/flux-basin/package.mjs'
import { sendMatch } from './unot-app.mjs'
import assert from 'node:assert/strict'
import { financePackage } from '../examples/finance/package.mjs'
import { createFixtureRole } from './test-role-fixture.mjs'
import { Permission } from '../shared/permissions.ts'

export async function testAppPackages({ api, runtimes, ids, memberId, origin }) {
  const runtime = runtimes.alpha
  const db = await runtime.getD1Database('DB')
  const root = '/api/servers/' + ids.alpha
  const pkg = await financePackage()
  const role = await createFixtureRole({ api, runtimes, ids }, { name: 'App reader', permissions: Permission.useGadgets | Permission.readData })
  const original = await db.prepare('SELECT role_id FROM users WHERE id=?').bind(memberId).first()
  const post = async (path, body, expected = 200, actor = 'alpha-owner') => (await api('alpha', path, { method: 'POST', actor, body, expected })).payload
  const install = async name => {
    const { gadget } = await post(root + '/gadgets', { name, roleIds: [role.id] })
    const base = '/api/gadgets/' + gadget.id
    const draft = (await post(base + '/package', { revision: 1, package: pkg })).gadget
    assert.equal(draft.draftRevision, 2)
    assert.deepEqual((await api('alpha', base + '/package')).payload, pkg)
    return { base, draft }
  }
  const { base, draft } = await install('Portable Finance')
  const table = draft.draftSpec.bindings[0].source.databaseId
  const action = { source: 'accounts', action: 'create', requestId: 'deposit', title: 'Cash', values: { Balance: 200, Currency: 'USD', 'Balance date': '2026-01-01' } }
  const preview = base + '/run?preview=1&version=2'
  assert.equal((await post(preview, { source: 'accounts' })).result.records[0].title, 'Демо')
  await post(preview, action, 403)
  await post(base + '/publish', { revision: 2 })
  const run = base + '/run?version=1'
  const html = await api('alpha', run)
  assert.match(await html.response.text(), /window.zugoid/)
  assert.match(html.response.headers.get('content-security-policy'), /sandbox allow-scripts/)
  assert.equal((await post(run, { source: 'accounts' })).result.total, 0)
  const { id } = (await post(run, action)).result
  assert.equal((await post(run, action)).result.id, id)
  await post(run, { ...action, title: 'Changed' }, 409)
  await post(run, { ...action, values: { Secret: 5 } }, 403)
  await post(base + '/actions', { bindingId: 'accounts', operation: 'create' }, 403)
  const subjectId = (await db.prepare('SELECT owner_id FROM server').first()).owner_id
  const token = async scopes => (await post(root + '/mcp-tokens', { name: 'Apps QA', subjectId, scopes })).token.token
  const tool = async (credential, name, args) => {
    const response = await runtime.dispatchFetch(origin + '/mcp', { method: 'POST', headers: {
      Host: new URL(origin).host, Authorization: 'Bearer ' + credential, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream',
    }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) })
    const text = await response.text()
    const { result } = JSON.parse(text.startsWith('event:') ? text.split('\ndata: ')[1].trim() : text)
    assert.ok(result, text.slice(0, 500))
    return JSON.parse(result.content[0].text)
  }
  const reader = await token(['data:read'])
  const target = { appId: draft.id, deployment: 1, source: 'accounts' }
  const discovery = await tool(reader, 'list_apps', {})
  assert.ok(discovery.some(app => app.appId === draft.id), JSON.stringify(discovery))
  assert.equal((await tool(reader, 'read_app', target)).records[0].id, id)
  assert.ok((await tool(reader, 'invoke_app', { ...target, ...action })).error)
  assert.equal((await tool(await token(['data:read', 'data:write']), 'invoke_app', { ...target, ...action })).id, id)
  const other = await install('Finance copy')
  await post(other.base + '/publish', { revision: 2 })
  const second = other.base + '/run?version=1'
  assert.equal((await post(second, { source: 'accounts' })).result.total, 0)
  const edit = { source: 'accounts', action: 'update', recordId: id, version: 1, values: { Balance: 500 } }
  await post(second, edit, 409)
  await post(run, edit)
  await post(run, edit, 409)
  await api('alpha', root + '/members/' + memberId, { method: 'PATCH', body: { roleId: role.id } })
  try {
    await post(run, { source: 'accounts' }, 200, 'alpha-member')
    await post(run, action, 403, 'alpha-member')
    await post(base + '/package', { revision: 2, package: { ...pkg, version: '2.1' } })
    await post(base + '/publish', { revision: 3 })
    await post(run, action, 409)
    await api('alpha', base, { method: 'PATCH', body: { revision: 3, roleIds: [] } })
    await post(base + '/run?version=2', { source: 'accounts' }, 404, 'alpha-member')
    await post(base + '/package', { revision: 4, fromVersion: 1 })
    await post(base + '/publish', { revision: 5 })
    await post(base + '/run?version=3', { source: 'accounts' }, 404, 'alpha-member')
    const record = (await post(base + '/run?version=3', { source: 'accounts' })).result.records[0]
    assert.equal(record.values.Balance, 500)
    assert.equal(await db.prepare('SELECT 1 FROM data_items WHERE database_id=?').bind(table).first(), null)
    await post(base + '/run?version=3', { ...edit, version: record.version, action: 'trash' })
    assert.equal((await post(base + '/run?version=3', { source: 'accounts' })).result.total, 0)
  } finally {
    await api('alpha', root + '/members/' + memberId, { method: 'PATCH', body: { roleId: original.role_id } })
    await api('alpha', root + '/roles/' + role.id, { method: 'DELETE' })
  }
  console.log('PASS: Apps packages, Finance, preview, deployment, role revocation, replay across HTTP and MCP, isolated stores and rollback')
}

export async function testGamePackage(api, server) {
  const post = async (path, body, expected = 200) => (await api('alpha', path, { method: 'POST', body, expected })).payload
  const { gadget } = await post('/api/servers/' + server + '/gadgets', { name: 'Game' })
  const base = '/api/gadgets/' + gadget.id
  const pkg = await gamePackage()
  const draft = (await post(base + '/package', { package: pkg, revision: 1 })).gadget
  await post(base + '/publish', { revision: 2 }, 409)
  const exported = (await api('alpha', base + '/package')).payload
  assert.deepEqual(exported, pkg)
  const id = 'm' + 'a'.repeat(14)
  const playUrl = 'https://dev.unot.app/join#' + id + '.1.' + 'a'.repeat(24)
  const match = await sendMatch(exported, async (name, input) => {
    if (name === 'game_sdk') return {}
    if (name === 'create_draft') assert.deepEqual(input, pkg.unot)
    else assert.equal(name, 'read_draft')
    return { ...pkg.unot, id, version: 1, playUrl, expiresAt: new Date(Date.now() + 86400000).toISOString() }
  })
  assert.equal(match.digest, draft.draftSpec.release.digest)
  await post(base + '/package', { revision: 2, package: { ...pkg, version: 'next' }, match }, 409)
  await post(base + '/package', { revision: 2, package: pkg, match })
  await post(base + '/publish', { revision: 3 })
  assert.equal((await api('alpha', base + '/runtime')).payload.spec.release.playUrl, playUrl)
  assert.deepEqual((await api('alpha', base + '/package?version=1')).payload, pkg)
  console.log('PASS: game package round trip, adapter contract, mismatched build rejection, private invite outside export')
}

export async function testPortableApps(api, server) {
  await testGamePackage(api, server)
  const post = async (path, body) => (await api('alpha', path, { method: 'POST', body })).payload
  const { gadget } = await post('/api/servers/' + server + '/gadgets', { name: 'Wallet' })
  const base = '/api/gadgets/' + gadget.id
  const pkg = await financePackage()
  await post(base + '/package', { revision: 1, package: pkg })
  await post(base + '/publish', { revision: 2 })
  const invoke = input => post(base + '/run?version=1', { source: 'accounts', ...input })
  const create = { action: 'create', requestId: 'opening', title: 'Card', values: { Balance: 825, Currency: 'EUR' } }
  const { result } = await invoke(create)
  const verify = async () => {
    assert.equal((await invoke(create)).result.id, result.id)
    const rows = (await invoke({})).result
    assert.equal(rows.total, 1)
    assert.equal(rows.records[0].values.Balance, 825)
    assert.deepEqual((await api('alpha', base + '/package?version=1')).payload, pkg)
    console.log('PASS: portable Finance with persistent records, release bytes and replay')
  }
  await verify()
  return verify
}
