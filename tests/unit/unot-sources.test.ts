import { expect, it } from 'vitest'
import { packageSchema } from '../../shared/app-package'

it('accepts larger Unot modules and caps the UTF-8 bytes across all sources', () => {
  const valid = (source: string) => packageSchema.safeParse({
    format: 'zugoid-app-v2', id: 'island', version: '1', resources: [],
    unot: { format: 'multiplayer', title: 'Island', files: {
      'client/main.ts': source, 'client/style.css': '', 'server.ts': 'export default {}', 'shared.ts': 'export {}',
    } },
  }).success
  expect(valid('a'.repeat(840000))).toBe(true)
  expect(valid('я'.repeat(425000))).toBe(false)
})
