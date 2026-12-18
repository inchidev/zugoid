import { expect, it } from 'vitest'
import { arrange, layout, openLayout, selectedIndexes, shareLayout, type Tool } from '../../shared/desktop'

const task: Tool = { key: 'task/' + crypto.randomUUID(), label: 'Budget', icon: 'task', to: '/tasks/allowed' }
const privateApp: Tool = { key: 'app/' + crypto.randomUUID(), label: 'Payroll', icon: 'app', to: '/apps?app=secret' }

it('restores the same Task twice using only the current member’s authorized catalog', async () => {
  const { tiles } = arrange([task.key, privateApp.key, task.key])
  const share = await shareLayout('server', tiles.map(t => ({ ...t, id: 'local-only' })))
  const text = atob(share.replaceAll('-', '+').replaceAll('_', '/'))
  for (const field of ['local-only', privateApp.key, privateApp.label, privateApp.to, task.key]) expect(text).not.toContain(field)
  expect(await openLayout('server', share, [task])).toEqual([tiles[0], tiles[2]])
  expect(await openLayout('other', share, [task, privateApp])).toEqual([])
  expect(await openLayout('server', share, [])).toEqual([])
  expect(await openLayout('server', share, [privateApp])).toEqual([tiles[1]])
})

it('never accepts paths from links, local state or a model response', async () => {
  const value = arrange(['task'])
  expect(layout.safeParse({ ...value, zoom: 0 }).success).toBe(false)
  expect(layout.safeParse({ ...value, tiles: [{ ...value.tiles[0], to: 'https://example.org' }] }).success).toBe(false)
  await expect(openLayout('s', 'x'.repeat(6001), [])).rejects.toThrow()
  expect(selectedIndexes('[1,0,1]', 2)).toEqual([1, 0])
  for (const invalid of ['[2]', '[]', '["//example.org"]', '[-1]', '[1.2]']) expect(() => selectedIndexes(invalid, 2)).toThrow()
})
