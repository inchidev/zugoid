import assert from 'node:assert/strict'
import { canvasFrames, openCanvas } from '../shared/desktop.ts'

export async function testDesktop(api, server) {
  const path = '/api/servers/' + server + '/desktop'
  const tile = { key: '/inbox', x: -200, y: 100, w: 600, h: 510 }
  const layout = { tiles: [tile], zoom: .6, x: 0, y: -10 }
  const save = (revision, expected = 200) => api('alpha', path, { method: 'PUT', body: { revision, layout }, expected })
  const empty = { revision: null, layout: null }
  assert.deepEqual((await api('alpha', path)).payload, empty)
  const first = (await save(null)).payload.revision
  await save(null, 409)
  const second = (await save(first)).payload.revision
  await save(first, 409)
  assert.deepEqual((await api('alpha', path)).payload, { revision: second, layout })
  assert.deepEqual((await api('alpha', path, { actor: 'alpha-member' })).payload, empty)
  await api('alpha', path, { method: 'PUT', body: { revision: second, layout, account: 'other' }, expected: 400 })

  const hidden = { ...tile, key: 'chat/' + crypto.randomUUID() }
  const frames = await canvasFrames(server, [tile, hidden, { ...tile, x: 600 }])
  const item = (await api('alpha', path + '-canvas', { method: 'POST', body: { title: 'Desktop views', frames } })).payload
  const { canvas } = (await api('alpha', '/api/items/' + item.id + '/canvas')).payload
  assert.equal(canvas.nodes.length, 3)
  assert.equal(JSON.stringify(canvas.nodes).includes(hidden.key), false)
  const items = await openCanvas(server, canvas.nodes, [{ key: tile.key }])
  assert.deepEqual(items.map(i => i.x).sort((a,b) => a - b), [-200, 600])
  console.log('PASS: personal Desktop isolation, stale write rejection, shared Canvas and per-recipient window filtering')
}
