import { expect, it } from 'vitest'
import { ids, mcpFixture } from '../helpers/outbound-mcp'
import { requireMemberForUser } from '../../server/utils/channel-access'
import { kitOperation } from '../../server/utils/kits'
import type { Membership } from '../../server/utils/guards'

import { sample } from '../helpers/kit'

const identity = { publisher: sample.publisher, id: sample.id }
async function fixture() {
  const f = mcpFixture()
  const actor = await requireMemberForUser(f.env, { id: ids.owner, kind: 'human', displayName: 'Owner' } as Membership['user'], ids.server)
  const call = (body: unknown) => kitOperation(f.env, actor, body)
  const plan = (kit = sample, activate = false) => call({ action: 'plan', manifest: JSON.stringify(kit), model: '@cf/test', activate })
  return { ...f, call, plan, owner: actor }
}

it('plans without writes, applies once and exports the portable manifest without local bindings', async () => {
  const f = await fixture()
  const preview = await f.plan()
  expect(preview).toMatchObject({ state: 'create', revision: 0, activate: false })
  expect(await f.call({ action: 'history', ...identity })).toEqual({ revisions: [] })
  const apply = { action: 'apply', manifest: JSON.stringify(sample), model: '@cf/test', activate: false,
    requestId: crypto.randomUUID(), ...('confirmation' in preview && { confirmation: preview.confirmation }) }
  const installed = await f.call(apply)
  expect(installed).toMatchObject({ revision: 1, version: '1.0.0' })
  expect(await f.call(apply)).toEqual(installed)
  expect(await f.call({ action: 'export', ...identity, revision: 1 })).toEqual({ manifest: JSON.stringify(sample) })
  expect(await f.plan()).toMatchObject({ state: 'current', revision: 1 })
  await expect(f.call({ ...apply, activate: true })).rejects.toMatchObject({ statusCode: 409 })
})

it('preserves a local edit across two releases, detects a conflict and rolls back as a new revision', async () => {
  const f = await fixture()
  async function install(kit: typeof sample, rollback = false) {
    const data = { manifest: JSON.stringify(kit), model: '@cf/test', rollback }
    const plan = await f.call({ ...data, action: 'plan' })
    if (!('confirmation' in plan)) throw Error('Missing confirmation')
    return f.call({ ...data, action: 'apply', requestId: crypto.randomUUID(), confirmation: plan.confirmation })
  }
  await install(sample)
  const next = structuredClone(sample)
  next.version = '1.1.0'
  next.resources[0]!.topic = 'New instructions'
  f.db.prepare("UPDATE agents SET instructions='Local' WHERE instructions='Check assets'").run()
  expect(await f.plan(next)).toMatchObject({ state: 'update', changes: expect.arrayContaining([
    { key: 'critic', field: 'instructions', action: 'keep' }, { key: 'desk', field: 'topic', action: 'update' },
  ]) })
  await install(next)
  expect(await install({ ...next, version: '1.2.0' })).toMatchObject({ revision: 3 })
  const conflict = structuredClone(next)
  conflict.version = '2.0.0'
  conflict.resources[1]!.instructions = 'Overwrite'
  expect(await f.plan(conflict)).toMatchObject({ state: 'conflict' })
  await expect(install(conflict)).rejects.toMatchObject({ statusCode: 409 })
  await expect(install(sample)).rejects.toMatchObject({ statusCode: 409 })
  expect(await install(sample, true)).toMatchObject({ revision: 4, version: '1.0.0' })
  expect(await f.plan()).toMatchObject({ changes: [{ key: 'critic', field: 'instructions', action: 'keep' }] })
})

it('lists only committed installations, even with two simultaneous confirmations or a failed write', async () => {
  const f = await fixture()
  const data = { manifest: JSON.stringify(sample), model: '@cf/test' }
  const preview = await f.plan()
  if (!('confirmation' in preview)) throw Error('Missing plan')
  const apply = { action: 'apply', ...data, requestId: crypto.randomUUID(), confirmation: preview.confirmation }
  f.db.exec("CREATE TRIGGER fail_channel BEFORE INSERT ON channels BEGIN SELECT RAISE(ABORT, 'offline'); END")
  await expect(f.call(apply)).rejects.toThrow()
  expect(await f.call({ action: 'list' })).toEqual({ kits: [] })
  f.db.exec('DROP TRIGGER fail_channel')
  const [first, second] = await Promise.all([f.call(apply), f.call(apply)])
  expect(first).toEqual(second)
  expect(await f.call({ action: 'list' })).toMatchObject({ kits: [{ ...identity, version: '1.0.0', revision: 1, model: '@cf/test' }] })
  expect(await f.call({ action: 'history', ...identity })).toMatchObject({ revisions: [expect.objectContaining({ revision: 1 })] })
})

it('rejects a changed version, unknown references, missing features and a stale or unauthorized confirmation', async () => {
  const f = await fixture()
  const preview = await f.plan()
  if (!('confirmation' in preview)) throw Error('Missing plan')
  const apply = { action: 'apply', manifest: JSON.stringify(sample), model: '@cf/test', requestId: crypto.randomUUID(), confirmation: preview.confirmation }
  await expect(f.call({ ...apply, activate: true })).rejects.toMatchObject({ statusCode: 409 })
  await expect(kitOperation(f.env, { ...f.owner, isOwner: false }, apply)).rejects.toMatchObject({ statusCode: 403 })
  await expect(f.call({ ...apply, manifest: apply.manifest.replace('critic', 'another') })).rejects.toMatchObject({ statusCode: 400 })
  await expect(f.call({ ...apply, manifest: apply.manifest.replace('{"format"', '{"format":"duplicate","format"') })).rejects.toMatchObject({ statusCode: 400 })
  await expect(f.plan({ ...sample, requires: { features: ['kits.core.v1', 'image.generate'] } })).rejects.toMatchObject({ statusCode: 409 })
  f.db.exec("UPDATE spaces SET agent_limit=1")
  await expect(f.call(apply)).rejects.toMatchObject({ statusCode: 429 })
  f.db.exec('UPDATE spaces SET agent_limit=NULL')
  await f.call(apply)
  await expect(f.plan({ ...sample, requires: { features: ['kits.core.v1'] }, resources: sample.resources.slice().reverse() })).rejects.toMatchObject({ statusCode: 409 })
})

it('accepts formatted local files and does not overwrite a competing revision', async () => {
  const f = await fixture()
  const data = { manifest: JSON.stringify(sample, null, 2), model: '@cf/test' }
  const planned = await f.call({ action: 'plan', ...data })
  if (!('confirmation' in planned)) throw Error('Missing confirmation')
  const request = () => f.call({ action: 'apply', ...data, confirmation: planned.confirmation, requestId: crypto.randomUUID() })
  const race = await Promise.allSettled([request(), request()])
  expect(race.filter(r => r.status === 'fulfilled')).toHaveLength(1)
  expect(race.find(r => r.status === 'rejected')?.reason).toMatchObject({ statusCode: 409 })
  expect(await f.call({ action: 'export', ...identity, revision: 1 })).toEqual({ manifest: JSON.stringify(sample) })
  expect(await f.plan()).toMatchObject({ state: 'current' })
})
