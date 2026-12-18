import { expect, it } from 'vitest'
import { packageSchema } from '../../shared/app-package'

it('reads select fields on linked resources without granting writes or accepting non-string examples', () => {
  const pkg = (actions: string[], status: unknown) => packageSchema.safeParse({
    format: 'zugoid-app-v2', id: 'ledger', version: '1', html: '<main></main>',
    resources: [{ key: 'items', label: 'Transactions', fields: [{ name: 'Status', type: 'select' }], actions,
      examples: [{ title: 'Rent', values: { Status: status } }] }],
  })
  expect(pkg([], 'Plan').success).toBe(true)
  expect(pkg([], null).success).toBe(true)
  expect(pkg([], true).success).toBe(false)
  for (const action of ['create', 'update', 'trash']) expect(pkg([action], 'Plan').success).toBe(false)
})
