import { stagePackage } from '../../server/utils/app-releases'
import { dataEnv } from '../helpers/data-env'
import { DatabaseSync } from 'node:sqlite'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { ALL_PERMISSIONS, Permission } from '../../shared/permissions'
import type { GadgetSpec } from '../../shared/gadgets'
import { INIT_SQL } from '../../server/utils/db'
import { createGadget, getGadgetDetail, listGadgets, publishGadget, updateGadget } from '../../server/utils/gadget-catalog'
import { composeGadgetSpec } from '../../server/utils/gadget-composer'
import { inferAiFunction } from '../../server/utils/ai-functions'
import { invokeGadget, openGadget, previewGadget, previewGadgetBuild } from '../../server/utils/gadget-runtime'
import { parseGadgetSpec, validateGadgetSpec } from '../../server/utils/gadget-spec'
import { agentTools } from '../../server/utils/agent-tools'
import type { Membership } from '../../server/utils/guards'
import { advanceFactoryBuilds, afterArtifactChange, createBuild, listBuilds, previewAppBuild, publishAppBuild, stageBuild } from '../../server/utils/factory-builds'
import type { ZugoidEnv } from '../../workers/env'
import { saveIntegrations } from '../../workers/integrations'

vi.mock('../../server/utils/ai-functions', () => ({ inferAiFunction: vi.fn() }))

beforeAll(() => vi.stubGlobal('createError', (input: { statusCode: number; statusMessage: string; data: unknown }) => Object.assign(new Error(input.statusMessage), input)))
afterAll(() => vi.unstubAllGlobals())


function actor(overrides: Partial<Membership> = {}): Membership {
  const base: Membership = {
    user: { id: 'owner', kind: 'human', displayName: 'Owner', avatarR2Key: null },
    serverId: '00000000-0000-4000-8000-000000000001',
    roleId: 'owner-role',
    roleName: 'Owner',
    perms: ALL_PERMISSIONS,
    ownerId: 'owner',
    isOwner: true,
    authorization: {
      serverId: '00000000-0000-4000-8000-000000000001',
      principal: { id: 'owner', kind: 'human', roleId: 'owner-role', roleName: 'Owner', permissions: ALL_PERMISSIONS, isOwner: true },
      credential: { kind: 'session' },
    },
  }
  const merged = { ...base, ...overrides }
  if (!overrides.authorization) merged.authorization = { ...base.authorization, principal: { ...base.authorization.principal, id: merged.user.id, roleId: merged.roleId, roleName: merged.roleName, permissions: merged.perms, isOwner: merged.isOwner } }
  return merged
}

function fixture() {
  const sqlite = new DatabaseSync(':memory:')
  sqlite.exec(INIT_SQL)
  sqlite.exec("INSERT INTO server_identity(singleton,id) VALUES (1,'00000000-0000-4000-8000-000000000001')")
  sqlite.exec(`
    INSERT INTO roles (id, key, name, permissions_bitmask) VALUES
      ('owner-role', 'owner', 'Owner', ${ALL_PERMISSIONS}),
      ('member-role', 'member', 'Member', ${Permission.useGadgets}),
      ('reviewer-role', 'custom', 'Reviewer', ${Permission.useGadgets});
    INSERT INTO users (id, kind, display_name, status, role_id, joined_at) VALUES
      ('owner', 'human', 'Owner', 'active', 'owner-role', CURRENT_TIMESTAMP),
      ('member', 'human', 'Member', 'active', 'member-role', CURRENT_TIMESTAMP);
    INSERT INTO server (id, name, owner_id) VALUES ('00000000-0000-4000-8000-000000000001', 'Server', 'owner');
    INSERT INTO database_definitions (id, name, position, created_by) VALUES
      ('leads', 'Leads', 1024, 'owner'),
      ('companies', 'Companies', 2048, 'owner');
    INSERT INTO database_fields (id, database_id, name, type, slot, config_json, created_by) VALUES
      ('lead-status', 'leads', 'Status', 'select', 'select_1', '{"options":["Open","Won"]}', 'owner'),
      ('lead-secret', 'leads', 'Secret', 'text', 'text_1', '{}', 'owner'),
      ('company-tier', 'companies', 'Tier', 'text', 'text_1', '{}', 'owner');
    INSERT INTO data_items (id, database_id, title, select_1, text_1, created_by) VALUES ('lead-1', 'leads', 'Acme deal', 'Open', 'Private note', 'owner');
    INSERT INTO data_items (id, database_id, title, text_1, created_by) VALUES ('company-1', 'companies', 'Acme', 'Enterprise', 'owner');
  `)
  return sqlite
}

const spec: GadgetSpec = {
  schemaVersion: 1,
  bindings: [{
    id: 'leads',
    label: 'Leads / All records',
    source: { type: 'database_view', databaseId: 'leads', viewId: 'default:leads' },
    fieldIds: ['lead-status'],
    operations: ['read', 'create', 'update'],
  }, {
    id: 'companies',
    label: 'Companies / All records',
    source: { type: 'database_view', databaseId: 'companies', viewId: 'default:companies' },
    fieldIds: ['company-tier'],
    operations: ['read'],
  }],
  sections: [
    { id: 'pipeline', bindingId: 'leads', title: 'Pipeline', presentation: 'table' },
    { id: 'accounts', bindingId: 'companies', title: 'Accounts', presentation: 'list' },
  ],
}

describe('Gadgets', () => {
  it('accepts multiple explicit Database View Bindings and rejects ambient capabilities', async () => {
    const sqlite = fixture()
    await expect(validateGadgetSpec(dataEnv(sqlite) as never, spec, { publish: true })).resolves.toEqual(spec)
    expect(() => parseGadgetSpec({ ...spec, bindings: [{ ...spec.bindings[0], operations: ['create'] }] })).toThrow('Every App Binding must allow read access')
    expect(() => parseGadgetSpec({ ...spec, sections: [{ ...spec.sections[0], bindingId: 'missing' }] })).toThrow('Every App Section must reference a Binding')
    sqlite.exec("DELETE FROM database_fields WHERE id = 'company-tier'")
    await expect(validateGadgetSpec(dataEnv(sqlite) as never, spec, { publish: true })).rejects.toThrow('missing or hidden Field')
    sqlite.close()
  })

  it('uses the assigned function model to select read-only sources without sending Record values', async () => {
    const sqlite = fixture()
    vi.mocked(inferAiFunction).mockResolvedValueOnce(JSON.stringify({ sources: [{ index: 1, presentation: 'list' }, { index: 0, presentation: 'table' }] }))
    const generated = await composeGadgetSpec(dataEnv(sqlite) as never, actor().authorization, 'Combine companies and leads')
    expect(generated.bindings.map(binding => binding.source.databaseId)).toEqual(['companies', 'leads'])
    expect(generated.sections.map(section => section.presentation)).toEqual(['list', 'table'])
    expect(generated.bindings.every(binding => binding.operations.join() === 'read')).toBe(true)
    const sent = vi.mocked(inferAiFunction).mock.calls.at(-1)![4]
    expect(sent).not.toContain('Acme deal')
    expect(sent).not.toContain('Enterprise')
    sqlite.close()
  })

  it('filters restricted Databases before any metadata reaches the model', async () => {
    const sqlite = fixture()
    const authorization = actor().authorization
    authorization.principal.isOwner = false
    authorization.principal.resourceAccess = { databases: ['leads'] }
    sqlite.exec(`UPDATE database_views SET config_json='{"visibleFieldIds":["lead-status"]}' WHERE database_id='leads'`)
    vi.mocked(inferAiFunction).mockResolvedValueOnce('{"sources":[{"index":0,"presentation":"table"}]}')
    const generated = await composeGadgetSpec(dataEnv(sqlite) as never, authorization, 'Show leads')
    const sent = vi.mocked(inferAiFunction).mock.calls.at(-1)![4]
    expect(sent).toContain('Leads')
    expect(sent).not.toContain('Companies')
    expect(sent).not.toContain('Tier')
    expect(sent).not.toContain('Secret')
    expect(generated.bindings[0]?.fieldIds).toEqual(['lead-status'])
    sqlite.close()
  })

  it.each([
    '{"sources":[{"index":12,"presentation":"table"}]}',
    '{"sources":[{"index":0,"presentation":"table"},{"index":0,"presentation":"list"}]}',
    '{"sources":[{"index":0,"presentation":"table","operations":["write"]}]}',
    'not json',
  ])('rejects model output that attempts to escape the prepared catalog: %s', async response => {
    const sqlite = fixture()
    vi.mocked(inferAiFunction).mockResolvedValueOnce(response)
    await expect(composeGadgetSpec(dataEnv(sqlite) as never, actor().authorization, 'Build an app')).rejects.toMatchObject({ statusCode: 422 })
    sqlite.close()
  })

  it('publishes an immutable multi-database runtime and enforces Binding operations', async () => {
    const sqlite = fixture()
    const env = dataEnv(sqlite) as never
    const manager = actor()
    const created = await createGadget(env, manager, { name: 'Sales desk', spec, roleIds: ['member-role'] })
    const published = await publishGadget(env, manager, created.id, created.draftRevision)
    expect(published.publishedVersion).toBe(1)

    const member = actor({
      user: { id: 'member', kind: 'human', displayName: 'Member', avatarR2Key: null },
      roleId: 'member-role', roleName: 'Member', perms: Permission.useGadgets, isOwner: false,
      authorization: {
        serverId: '00000000-0000-4000-8000-000000000001',
        principal: { id: 'member', kind: 'human', roleId: 'member-role', roleName: 'Member', permissions: Permission.useGadgets, isOwner: false },
        credential: { kind: 'session' },
      },
    })
    const catalog = await listGadgets(env, member)
    expect(catalog.gadgets.map(gadget => gadget.name)).toEqual(['Sales desk'])
    const runtime = await openGadget(env, member, created.id)
    expect(runtime.datasets.map(dataset => dataset.database.name)).toEqual(['Leads', 'Companies'])
    expect(runtime.datasets[0]?.items[0]?.values).toEqual({ 'lead-status': 'Open' })
    expect(runtime.datasets[1]?.items[0]?.values).toEqual({ 'company-tier': 'Enterprise' })

    const item = await invokeGadget(env, member, created.id, {
      bindingId: 'leads', operation: 'create', title: 'Beta deal', values: { 'lead-status': 'Won' },
    })
    expect(item).toMatchObject({ databaseId: 'leads', title: 'Beta deal', values: { 'lead-status': 'Won' } })
    expect(item.values).toEqual({ 'lead-status': 'Won' })
    const updated = await invokeGadget(env, member, created.id, {
      bindingId: 'leads', operation: 'update', recordId: 'lead-1', version: 1, title: 'Updated deal',
    })
    expect(updated.values).toEqual({ 'lead-status': 'Open' })
    await expect(invokeGadget(env, member, created.id, {
      bindingId: 'companies', operation: 'update', recordId: 'company-1', version: 1, title: 'Changed',
    })).rejects.toThrow('does not allow that operation')
    expect(sqlite.prepare("SELECT COUNT(*) as count FROM data_items WHERE database_id = 'companies'").get()).toEqual({ count: 1 })
    sqlite.close()
  })

  it('keeps draft identity and Role access private until the next publish', async () => {
    const sqlite = fixture()
    const env = dataEnv(sqlite) as never
    const manager = actor()
    const member = actor({ roleId: 'member-role', roleName: 'Member', perms: Permission.useGadgets, isOwner: false })
    const reviewer = actor({ roleId: 'reviewer-role', roleName: 'Reviewer', perms: Permission.useGadgets, isOwner: false })
    const created = await createGadget(env, manager, {
      name: 'Published sales desk',
      description: 'Published description',
      spec,
      roleIds: ['member-role'],
    })
    const published = await publishGadget(env, manager, created.id, created.draftRevision)

    const draft = await updateGadget(env, manager, created.id, {
      revision: published.draftRevision,
      name: 'Private draft name',
      description: 'Private draft description',
      roleIds: ['reviewer-role'],
    })

    expect((await listGadgets(env, member)).gadgets[0]).toMatchObject({
      name: 'Published sales desk',
      description: 'Published description',
      publishedVersion: 1,
    })
    expect((await openGadget(env, member, created.id)).gadget).toMatchObject({
      name: 'Published sales desk',
      description: 'Published description',
      version: 1,
    })
    expect((await listGadgets(env, reviewer)).gadgets).toEqual([])
    await expect(openGadget(env, reviewer, created.id)).rejects.toThrow('App not found')

    await publishGadget(env, manager, created.id, draft.draftRevision)
    expect((await listGadgets(env, member)).gadgets).toEqual([])
    await expect(openGadget(env, member, created.id)).rejects.toThrow('App not found')
    expect((await listGadgets(env, reviewer)).gadgets[0]).toMatchObject({
      name: 'Private draft name',
      description: 'Private draft description',
      publishedVersion: 2,
    })
    expect((await openGadget(env, reviewer, created.id)).gadget).toMatchObject({
      name: 'Private draft name',
      description: 'Private draft description',
      version: 2,
    })
    sqlite.close()
  })

  it('opens a saved or built App draft with Data and leaves the published version unchanged', async () => {
    const sqlite = fixture()
    const env = dataEnv(sqlite) as never
    const manager = actor()
    const created = await createGadget(env, manager, { name: 'Live desk', spec, roleIds: ['member-role'] })
    const v1 = await publishGadget(env, manager, created.id, created.draftRevision)
    await updateGadget(env, manager, created.id, { revision: v1.draftRevision, name: 'Editor preview' })
    const draft = await previewGadget(env, manager, created.id)
    expect(draft.gadget.name).toBe('Editor preview')
    expect(draft.datasets[0]?.items[0]?.values).toEqual({ 'lead-status': 'Open' })
    const build = await previewGadgetBuild(env, manager, created.id, { spec, name: 'Factory preview' })
    expect(build.gadget.name).toBe('Factory preview')
    const member = actor({ roleId: 'member-role', roleName: 'Member', perms: Permission.useGadgets, isOwner: false })
    await expect(previewGadget(env, member, created.id)).rejects.toMatchObject({ statusCode: 403 })
    expect((await openGadget(env, member, created.id)).gadget).toMatchObject({ name: 'Live desk', version: 1 })
    sqlite.close()
  })

  it.each(['deployment', 'settings'] as const)('builds an App from a Project Version with Lizard configured through %s', async (source) => {
    const sqlite = fixture()
    const manager = actor()
    const values = new Map<string, string>()
    const alarm = vi.fn(async () => {})
    const commit = 'a'.repeat(40)
    const revoke = vi.fn(async () => {})
    const env = {
      ...dataEnv(sqlite),
      FILES: { put: (key: string, value: string) => values.set(key, value),
        get: (key: string) => values.has(key) ? { json: () => JSON.parse(values.get(key)!) } : null },
      AUTH_SECRET: 'factory-fixture-auth-secret-for-encryption',
      SERVER_DO: { getByName: () => ({ runFactoryBuilds: alarm }) },
      FACTORY_CODE: { get: async () => ({
        info: async () => ({ remote: 'https://git.fixture.test/source' }),
        createToken: async () => ({ id: 'read', plaintext: 'fixture-artifacts-token' }),
        revokeToken: revoke, [Symbol.dispose]: () => {},
      }) },
    } as unknown as ZugoidEnv
    const lizard = { FACTORY_LIZARD_KEY: 'fixture-runner-key', FACTORY_LIZARD_PROJECT: 'fixture-project' }
    if (source === 'deployment') Object.assign(env, lizard)
    else await saveIntegrations(env, lizard)
    const artifact = { spec, name: 'Checked App' }
    const network = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = new URL(String(input))
      if (url.pathname.endsWith('/info/refs')) {
        const tag = 'b'.repeat(40)
        const line = (value: string) => (value.length + 4).toString(16).padStart(4, '0') + value
        return new Response(line(tag + ' refs/tags/v1.0.0\n') + line(commit + ' refs/tags/v1.0.0^{}\n') + '0000')
      }
      if (url.pathname.endsWith('/api/sandboxes')) {
        expect(new Headers(init?.headers).get('authorization')).toBe('Bearer fixture-runner-key')
        expect(JSON.parse(String(init?.body)).projectId).toBe('fixture-project')
        return Response.json({ sandboxId: 'build-fixture' })
      }
      if (url.pathname.endsWith('/exec')) return Response.json({ exitCode: 0, stdout: 'checks passed' })
      if (url.pathname.endsWith('/files')) return new Response(url.searchParams.get('path') === '/tmp/factory-exit' ? '0' : JSON.stringify(artifact))
      if (init?.method === 'DELETE') return new Response(null, { status: 204 })
      throw new Error('Unexpected build request')
    })
    try {
      sqlite.exec(`INSERT INTO projects(id,name,created_by,created_at,updated_at) VALUES('proj','Apps','owner',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP);
        INSERT INTO project_repositories(id,project_id,provider,host,external_id,slug,default_branch,created_by,created_at)
        VALUES('repo','proj','artifacts','https://git.fixture.test','artifact-id','desk','main','owner',CURRENT_TIMESTAMP);
        INSERT INTO project_releases(id,project_id,repository_id,repository,tag,version,sha,created_by,created_at)
        VALUES('release','proj','repo','desk','v1.0.0','1.0.0','${commit}','owner',CURRENT_TIMESTAMP);`)
      const app = await createGadget(env, manager, { name: 'Desk', spec, roleIds: ['member-role'] })
      env.FACTORY_PIPELINE_PROJECTS = JSON.stringify({ proj: { kind: 'app', app: app.id } })
      await afterArtifactChange(env, { repositoryId: 'repo' }, 'refs/tags/v1.0.0', commit)
      expect(alarm).toHaveBeenCalledTimes(1)
      const { builds: [queued] } = await listBuilds(env, manager, 'proj')
      expect(queued).toMatchObject({ sha: commit, state: 'queued' })
      const duplicate = await createBuild(env, manager, 'proj', { repoId: 'repo', ref: 'refs/tags/v1.0.0' })
      expect(duplicate.id).toBe(queued!.id)
      await advanceFactoryBuilds(env, 'proj')
      expect(revoke).toHaveBeenCalledWith('read')
      await advanceFactoryBuilds(env, 'proj')
      await stageBuild(env, manager, 'proj', queued!.id)
      expect((await previewAppBuild(env, manager, 'proj', queued!.id)).gadget.name).toBe(artifact.name)
      expect((await getGadgetDetail(env, manager, app.id)).publishedVersion).toBeNull()
      expect((await publishAppBuild(env, manager, 'proj', queued!.id)).publishedVersion).toBe(1)
      expect((await publishAppBuild(env, manager, 'proj', queued!.id)).publishedVersion).toBe(1)
      expect((await openGadget(env, manager, app.id)).gadget.name).toBe(artifact.name)
      expect(network.mock.calls.at(-1)?.[1]?.method).toBe('DELETE')
    } finally {
      network.mockRestore()
      sqlite.close()
    }
  })

  it('cannot update a Record outside a bound filtered View', async () => {
    const sqlite = fixture()
    sqlite.exec(`
      INSERT INTO database_views (id, database_id, name, config_json, created_by) VALUES
        ('open-leads', 'leads', 'Open leads', '{"visibleFieldIds":null,"filters":[{"fieldId":"lead-status","operator":"equals","value":"Open"}],"sorts":[],"groupFieldId":null,"dateFieldId":null}', 'owner');
      INSERT INTO data_items (id, database_id, title, select_1, created_by) VALUES
        ('lead-won', 'leads', 'Closed deal', 'Won', 'owner');
    `)
    const env = dataEnv(sqlite) as never
    const filteredSpec: GadgetSpec = {
      schemaVersion: 1,
      bindings: [{
        id: 'open-leads',
        label: 'Leads / Open leads',
        source: { type: 'database_view', databaseId: 'leads', viewId: 'open-leads' },
        fieldIds: ['lead-status'],
        operations: ['read', 'update'],
      }],
      sections: [{ id: 'pipeline', bindingId: 'open-leads', title: 'Open leads', presentation: 'table' }],
    }
    const created = await createGadget(env, actor(), { name: 'Open pipeline', spec: filteredSpec, roleIds: ['member-role'] })
    await publishGadget(env, actor(), created.id, created.draftRevision)
    const member = actor({ roleId: 'member-role', perms: Permission.useGadgets, isOwner: false })

    await expect(invokeGadget(env, member, created.id, {
      bindingId: 'open-leads', operation: 'update', recordId: 'lead-won', version: 1, title: 'Not allowed',
    })).rejects.toThrow('does not belong to this App Binding')
    expect(sqlite.prepare("SELECT title FROM data_items WHERE id = 'lead-won'").get()).toEqual({ title: 'Closed deal' })
    sqlite.close()
  })
})

it('rejects manually supplied restricted bindings on create, edit and publish', async () => {
  const sqlite = fixture()
  const env = dataEnv(sqlite) as never
  const owner = actor()
  const created = await createGadget(env, owner, { name: 'Restricted draft', spec })
  const manager = actor({ isOwner: false })
  manager.authorization.principal.isOwner = false
  manager.authorization.principal.resourceAccess = { databases: ['leads'] }
  await expect(createGadget(env, manager, { name: 'Forged', spec })).rejects.toMatchObject({ statusCode: 403 })
  await expect(updateGadget(env, manager, created.id, { revision: created.draftRevision, spec })).rejects.toMatchObject({ statusCode: 403 })
  await expect(publishGadget(env, manager, created.id, created.draftRevision)).rejects.toMatchObject({ statusCode: 403 })
  expect(sqlite.prepare('SELECT published_version FROM gadgets WHERE id=?').get(created.id)).toMatchObject({ published_version: null })
  sqlite.close()
})

it('requires source access for draft creation, updates and publication', async () => {
  const sqlite = fixture(), env = dataEnv(sqlite) as never
  const base = actor()
  const limited = actor({ isOwner: false, authorization: { ...base.authorization, principal: { ...base.authorization.principal, isOwner: false, resourceAccess: { databases: ['leads'] } } } })
  try {
    await expect(createGadget(env, limited, { name: 'Denied', spec })).rejects.toMatchObject({ statusCode: 403 })
    expect(sqlite.prepare('SELECT count(*) AS count FROM gadgets').get()).toMatchObject({ count: 0 })
    const allowed = { ...spec, bindings: spec.bindings.slice(0, 1), sections: spec.sections.filter(section => section.bindingId === spec.bindings[0]!.id) }
    const created = await createGadget(env, limited, { name: 'Allowed', spec: allowed })
    await expect(publishGadget(env, limited, created.id, created.draftRevision)).resolves.toMatchObject({ publishedVersion: 1 })
    const privateDraft = await createGadget(env, base, { name: 'Other manager', spec })
    await expect(updateGadget(env, limited, privateDraft.id, { revision: privateDraft.draftRevision, name: 'Take over' })).rejects.toMatchObject({ statusCode: 403 })
    await expect(publishGadget(env, limited, privateDraft.id, privateDraft.draftRevision)).rejects.toMatchObject({ statusCode: 403 })
    expect(sqlite.prepare('SELECT name,published_version FROM gadgets WHERE id=?').get(privateDraft.id)).toMatchObject({ name: 'Other manager', published_version: null })
  } finally { sqlite.close() }
})


it('applies delegation action ceilings before listing, editing or running Apps', async () => {
  const sqlite = fixture(), env = dataEnv(sqlite) as never
  const base = actor()
  const created = await createGadget(env, base, { name: 'Published', spec, roleIds: ['member-role'] })
  await publishGadget(env, base, created.id, created.draftRevision)
  const delegated = actor({ authorization: { ...base.authorization, delegation: { by: 'delegator', permissions: ALL_PERMISSIONS, isOwner: true, actions: [] } } })
  try {
    await expect(listGadgets(env, delegated)).rejects.toMatchObject({ statusCode: 403 })
    await expect(createGadget(env, delegated, { name: 'Denied', spec })).rejects.toMatchObject({ statusCode: 403 })
    await expect(openGadget(env, delegated, created.id)).rejects.toMatchObject({ statusCode: 403 })
  } finally { sqlite.close() }
})


it('does not turn manager status into private source access, but honors an explicit published Role grant', async () => {
  const sqlite = fixture(), env = dataEnv(sqlite) as never
  const base = actor()
  const limited = actor({ roleId: 'reviewer-role', isOwner: false, authorization: { ...base.authorization, principal: { ...base.authorization.principal, roleId: 'reviewer-role', isOwner: false, resourceAccess: { databases: ['leads'] } } } })
  try {
    const created = await createGadget(env, base, { name: 'Private published source', spec })
    await publishGadget(env, base, created.id, created.draftRevision)
    await expect(getGadgetDetail(env, limited, created.id)).rejects.toMatchObject({ statusCode: 403 })
    await expect(openGadget(env, limited, created.id)).rejects.toMatchObject({ statusCode: 403 })
    await expect(invokeGadget(env, limited, created.id, { bindingId: 'leads', operation: 'create', title: 'Denied', values: {} })).rejects.toMatchObject({ statusCode: 403 })
    const granted = await updateGadget(env, base, created.id, { revision: created.draftRevision, roleIds: ['reviewer-role'] })
    await publishGadget(env, base, created.id, granted.draftRevision)
    await expect(openGadget(env, limited, created.id)).resolves.toBeTruthy()
  } finally { sqlite.close() }
})


it('denies model composition before inference when the delegated Apps action is missing', async () => {
  const sqlite = fixture()
  const base = actor().authorization
  const delegated = { ...base, delegation: { by: 'delegator', permissions: ALL_PERMISSIONS, isOwner: true, actions: [] } }
  const calls = vi.mocked(inferAiFunction).mock.calls.length
  try {
    await expect(composeGadgetSpec(dataEnv(sqlite) as never, delegated, 'Compose an app')).rejects.toMatchObject({ statusCode: 403 })
    expect(vi.mocked(inferAiFunction).mock.calls).toHaveLength(calls)
  } finally { sqlite.close() }
})

describe('Agent App drafts', () => {
  const serverId = '00000000-0000-4000-8000-000000000001'
  const appPermissions = Permission.manageGadgets | Permission.manageDatabases | Permission.readData | Permission.writeData
  function agentFixture(initiatorPermissions = ALL_PERMISSIONS, resourceAccess?: { databases: string[] }) {
    const sqlite = fixture()
    sqlite.exec(`INSERT INTO roles (id, key, name, permissions_bitmask) VALUES ('agent-role', 'custom:agent', 'Agent', ${appPermissions});
      INSERT INTO users (id, kind, display_name, status, role_id, joined_at) VALUES ('app-agent', 'agent', 'Builder', 'active', 'agent-role', CURRENT_TIMESTAMP);`)
    const authorization = {
      serverId,
      principal: { id: 'app-agent', kind: 'agent' as const, roleId: 'agent-role', roleName: 'Agent', permissions: appPermissions & initiatorPermissions, isOwner: false, ...(resourceAccess ? { resourceAccess } : {}) },
      credential: { kind: 'agent_runtime' as const, id: 'run-1' },
      delegation: { by: 'owner', permissions: initiatorPermissions, isOwner: initiatorPermissions === ALL_PERMISSIONS },
    }
    return { sqlite, env: dataEnv(sqlite) as never, tools: agentTools(dataEnv(sqlite) as never, authorization as never, () => {}) }
  }

  it('runs the same installed operation as an Agent and refuses tampered packages', async () => {
    const { sqlite } = agentFixture()
    const files = new Map<string, string>()
    const env = { ...dataEnv(sqlite), FILES: {
      put: (key: string, text: string) => files.set(key, text),
      get: (key: string) => files.has(key) ? { text: () => files.get(key) } : null,
    } } as unknown as ZugoidEnv
    try {
      const member = actor()
      const app = await createGadget(env, member, { name: 'Desk' })
      const pkg = {
        format: 'zugoid-app-v2' as const, id: 'studio', version: '1', html: '<p>Desk</p>',
        resources: [{ key: 'tickets', label: 'Tickets', fields: [], actions: ['create' as const] }],
      }
      const draft = await stagePackage(env, member, app.id, { revision: 1, package: pkg })
      await publishGadget(env, member, app.id, draft.draftRevision)
      const auth = { ...member.authorization, credential: { kind: 'agent_runtime' as const, id: 'run-1' },
        principal: { ...member.authorization.principal, kind: 'agent' as const, id: 'app-agent', isOwner: false,
          roleId: 'agent-role', permissions: appPermissions } }
      const tools = agentTools(env, auth, () => {})
      const target = { appId: app.id, deployment: 1, source: 'tickets' }
      const op = { ...target, action: 'create', requestId: 'one', title: 'Order' }
      const result = await tools.call('invoke_app', op)
      expect(await tools.call('invoke_app', op)).toEqual(result)
      expect(await tools.call('read_app', target)).toMatchObject({ total: 1, records: [{ title: 'Order' }] })
      const game = await createGadget(env, member, { name: 'Game' })
      const source = { 'server.ts': 'server', 'shared.ts': 'shared', 'client/main.ts': 'main', 'client/style.css': '' }
      await stagePackage(env, member, game.id, { revision: 1, package: {
        format: 'zugoid-app-v2', id: 'arena', version: '1', resources: [], unot: { format: 'multiplayer', title: 'Arena', files: source },
      } })
      const change = { appId: game.id, revision: 2, gameFiles: { 'server.ts': 'next' } }
      expect(await tools.call('update_app_draft', change)).toMatchObject({ revision: 3, publishedVersion: null })
      await expect(tools.call('update_app_draft', change)).rejects.toThrow()
      expect(await tools.call('get_app_draft', { appId: game.id, gameFile: 'server.ts' })).toMatchObject({ content: 'next' })
      files.set([...files.keys()][0]!, '{}')
      await expect(tools.call('read_app', target)).rejects.toThrow(/verification/)
    } finally { sqlite.close() }
  })

  it('shares typed records with the published App while preserving each grant', async () => {
    const { sqlite, env, tools } = agentFixture()
    try {
      const app = await createGadget(env, actor(), { name: 'Pipeline', spec, roleIds: ['member-role'] })
      await publishGadget(env, actor(), app.id, app.draftRevision)
      const added = await tools.call('create_record', { databaseId: 'leads', title: 'Zeta deal', values: { 'lead-status': 'Open' } }) as { item: { id: string } }
      const runtime = await openGadget(env, actor(), app.id)
      expect(runtime.datasets[0]?.items.find(row => row.id === added.item.id)?.values).toEqual({ 'lead-status': 'Open' })
      await invokeGadget(env, actor(), app.id, { bindingId: 'leads', operation: 'update', recordId: added.item.id, version: 1, values: { 'lead-status': 'Won' } })
      const read = await tools.call('read_records', { databaseId: 'leads', search: 'Zeta deal' })
      expect(read).toMatchObject({ items: [{ id: added.item.id, version: 2, values: { 'lead-status': 'Won' } }] })
    } finally { sqlite.close() }
  })

  it('lets an Agent create and change a draft that nobody else can open until a person publishes it', async () => {
    const { sqlite, env, tools } = agentFixture()
    try {
      const created = await tools.call('create_app_draft', { name: 'Pipeline', spec }) as { appId: string; revision: number; publishedVersion: number | null }
      expect(created).toMatchObject({ publishedVersion: null })
      expect(await tools.call('list_app_drafts', {})).toMatchObject({ apps: [{ appId: created.appId, name: 'Pipeline' }] })
      const changed = await tools.call('update_app_draft', { appId: created.appId, revision: created.revision, name: 'Pipeline board' }) as { revision: number }
      await expect(tools.call('update_app_draft', { appId: created.appId, revision: created.revision, name: 'Stale' })).rejects.toMatchObject({ statusCode: 409 })
      expect(changed.revision).toBe(created.revision + 1)
      // No access was given and nothing was published: a Member sees no App.
      expect((await listGadgets(env, actor({ user: { id: 'member', kind: 'human', displayName: 'Member', avatarR2Key: null }, roleId: 'member-role', isOwner: false, perms: Permission.useGadgets }))).gadgets).toEqual([])
      expect(sqlite.prepare('SELECT count(*) AS n FROM grants WHERE gadget_id IS NOT NULL OR gadget_version_id IS NOT NULL').get()!.n).toBe(0)
      await expect(tools.call('publish_app', {})).rejects.toMatchObject({ statusCode: 403 })
      expect(sqlite.prepare("SELECT action FROM audit_log WHERE actor_id='app-agent' ORDER BY rowid").all().map(row => row.action)).toEqual(['gadget.create', 'gadget.update'])
    } finally { sqlite.close() }
  })

  it('keeps Agent drafts within the person who asks and the Agent’s Database scope', async () => {
    const member = agentFixture(Permission.useAgents | Permission.readData)
    try {
      await expect(member.tools.call('create_app_draft', { name: 'Denied', spec })).rejects.toMatchObject({ statusCode: 403 })
      const found = await member.tools.call('search_tools', { query: 'app draft' }) as { tools: { name: string }[] }
      expect(found.tools.filter(tool => tool.name.includes('app_draft'))).toEqual([])
    } finally { member.sqlite.close() }
    const scoped = agentFixture(ALL_PERMISSIONS, { databases: ['leads'] })
    try {
      await expect(scoped.tools.call('create_app_draft', { name: 'Companies too', spec })).rejects.toMatchObject({ statusCode: 403 })
      await expect(scoped.tools.call('create_app_draft', { name: 'Leads', spec: { ...spec, bindings: [spec.bindings[0]], sections: [spec.sections[0]] } })).resolves.toMatchObject({ name: 'Leads' })
    } finally { scoped.sqlite.close() }
  })
})
