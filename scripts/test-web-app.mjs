import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'

const appId = 'f663a101-ed31-4e94-a994-5d2d73bcf7c1'
const projectId = '8897899d-5584-413b-b9cf-08badcbcc056'
const target = { kind: 'app', app: appId }
const gameProjectId = 'a4cb8b54-d39c-49fc-a504-2a6bf9a56615'
const gameTarget = { kind: 'external', key: 'farm' }
const gameFiles = { 'game.json': 'e30=', 'server.mjs': 'ZXhwb3J0IHt9' }
const sha256 = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const gameDigest = sha256(Object.entries(gameFiles))
const gameUrl = 'https://example.org/app/game/farm:v1'
export const testFactoryTargets = JSON.stringify({ [projectId]: target, [gameProjectId]: gameTarget })

export async function testExternalBuildReceiver(request) {
  assert.equal(request.method, 'POST')
  assert.equal(request.headers.get('Authorization'), 'Bearer delivery-integration-only')
  assert.deepEqual(await request.json(), {
    projectId: gameProjectId, key: 'farm', commit: 'b'.repeat(40), digest: gameDigest, files: gameFiles, release: true,
  })
  return Response.json({ key: 'farm', digest: gameDigest, previewUrl: gameUrl })
}

export async function testWebApp({ api, runtimes, ids }) {
  const db = await runtimes.alpha.getD1Database('DB')
  const bucket = await runtimes.alpha.getR2Bucket('FILES')
  const { owner_id: owner } = await db.prepare('SELECT owner_id FROM server').first()
  const database = (await api('alpha', `/api/servers/${ids.alpha}/databases`, {
    method: 'POST',
    body: { name: 'Finance · Accounts', fields: [{ name: 'Balance', type: 'number' }, { name: 'Currency', type: 'text' }, { name: 'Note', type: 'text' }] },
  })).payload.database
  const [balance, currency, note] = database.fields
  for (let page = 0; page < 3; page++) {
    await api('alpha', `/api/databases/${database.id}/import`, { method: 'POST', body: {
      preview: false,
      rows: Array.from({ length: page < 2 ? 50 : 1 }, (_, i) => ({
        requestId: `web-app-${page}-${i}`, title: `Account ${page}-${i}`, values: { [balance.id]: 10, [currency.id]: 'USD', [note.id]: 'test-only hidden value' },
      })),
    } })
  }

  const spec = {
    schemaVersion: 1,
    bindings: [{
      id: 'accounts', label: 'Accounts', source: { type: 'database_view', databaseId: database.id, viewId: 'default:' + database.id },
      fieldIds: [balance.id, currency.id], operations: ['read'],
    }],
    sections: [{ id: 'accounts', bindingId: 'accounts', title: 'Accounts', presentation: 'table' }],
  }
  const repo = randomUUID(), build = randomUUID(), sha = 'a'.repeat(40), date = new Date().toISOString()
  const html = await readFile(new URL('../examples/finance/index.html', import.meta.url), 'utf8')
  const worker = await readFile(new URL('../examples/finance/worker.mjs', import.meta.url), 'utf8')
  const output = { format: 'web-v1', html, worker }
  const digest = sha256(output)
  await db.batch([
    db.prepare('INSERT INTO gadgets(id,name,draft_spec_json,created_by,created_at,updated_at) VALUES(?,?,?,?,?,?)').bind(appId, 'Finance QA', JSON.stringify(spec), owner, date, date),
    db.prepare('INSERT INTO projects(id,name,created_by,created_at,updated_at) VALUES(?,?,?,?,?)').bind(projectId, 'Finance QA', owner, date, date),
    db.prepare("INSERT INTO project_repositories(id,project_id,provider,host,external_id,slug,default_branch,created_by,created_at) VALUES(?,?,'artifacts','https://git.example.com',?,'finance-qa','main',?,?)").bind(repo, projectId, repo, owner, date),
    db.prepare("INSERT INTO project_releases(id,project_id,repository_id,repository,tag,version,sha,created_by,created_at) VALUES(?,?,?,'finance-qa','v1.0.0','1.0.0',?,?,?)").bind(randomUUID(), projectId, repo, sha, owner, date),
    db.prepare("INSERT INTO project_builds(id,project_id,repository_id,ref,sha,state,destination,digest,created_at) VALUES(?,?,?,'refs/tags/v1.0.0',?,'ready',?,?,?)").bind(build, projectId, repo, sha, JSON.stringify(target), digest, date),
  ])
  await bucket.put(`factory-builds/${projectId}/${build}.json`, JSON.stringify({ target, output }))
  const prefix = `/api/projects/${projectId}/builds/${build}`
  const endpoint = `/api/gadgets/${appId}/web?version=1`
  const scenario = { today: '2026-12-03', currency: 'USD', price: 500, reserve: 50 }
  await api('alpha', endpoint, { expected: 404 })
  await api('alpha', prefix + '/stage', { method: 'POST' })
  const preview = (await api('alpha', prefix + '/preview')).payload
  assert.equal(preview.web, true)
  const previewUrl = endpoint + '&factory=' + projectId + '&build=' + build
  assert.equal((await api('alpha', previewUrl, { method: 'POST', body: scenario })).payload.result.balance, 1010)
  await api('alpha', prefix + '/publish', { method: 'POST' })
  await api('alpha', endpoint, { actor: 'anonymous', expected: 401 })
  const frame = await api('alpha', endpoint)
  assert.match(frame.response.headers.get('Content-Security-Policy'), /sandbox allow-scripts/)
  assert.match(await frame.response.text(), /Деньги по датам/)
  const result = (await api('alpha', endpoint, { method: 'POST', body: scenario })).payload.result
  assert.equal(result.balance, 1010)
  assert.equal(result.earliest, '2026-12-03')
  assert.equal(result.status, 'ready')
  assert.ok(!JSON.stringify(result).includes('test-only hidden value'))
  console.log('PASS: Factory stages and publishes a Web App, sandboxed HTML opens and a real Worker Loader reads all authorized Data pages')
}

export async function testExternalFactoryBuild({ api, runtimes }) {
  const db = await runtimes.alpha.getD1Database('DB')
  const bucket = await runtimes.alpha.getR2Bucket('FILES')
  const { owner_id: owner } = await db.prepare('SELECT owner_id FROM server').first()
  const repo = randomUUID(), build = randomUUID(), sha = 'b'.repeat(40), date = new Date().toISOString()
  await db.batch([
    db.prepare('INSERT INTO projects(id,name,created_by,created_at,updated_at) VALUES(?,?,?,?,?)').bind(gameProjectId, 'Farm QA', owner, date, date),
    db.prepare("INSERT INTO project_repositories(id,project_id,provider,host,external_id,slug,default_branch,created_by,created_at) VALUES(?,?,'artifacts','https://git.example.com',?,'farm-qa','main',?,?)").bind(repo, gameProjectId, repo, owner, date),
    db.prepare("INSERT INTO project_releases(id,project_id,repository_id,repository,tag,version,sha,created_by,created_at) VALUES(?,?,?,'farm-qa','v1.0.0','1.0.0',?,?,?)").bind(randomUUID(), gameProjectId, repo, sha, owner, date),
    db.prepare("INSERT INTO project_builds(id,project_id,repository_id,ref,sha,state,destination,digest,created_at) VALUES(?,?,?,'refs/tags/v1.0.0',?,'ready',?,?,?)").bind(build, gameProjectId, repo, sha, JSON.stringify(gameTarget), gameDigest, date),
  ])
  await bucket.put(`factory-builds/${gameProjectId}/${build}.json`, JSON.stringify({ target: gameTarget, output: { files: gameFiles } }))
  const result = (await api('alpha', `/api/projects/${gameProjectId}/builds/${build}/stage`, { method: 'POST' })).payload
  assert.equal(result.previewUrl, gameUrl)
  assert.equal(result.appRevision, null)
  console.log('PASS: Factory stages tagged External artifacts with the original game, files, commit, digest and release contract')
}
