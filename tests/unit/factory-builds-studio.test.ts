import { afterEach, describe, expect, it, vi } from 'vitest'
import { ids, mcpFixture } from '../helpers/outbound-mcp'
import { Permission } from '../../shared/permissions'
import { lizardApiBase } from '../../server/utils/factory-lizard'
import { buildDestination, listBuilds, setBuildTarget, stageBuild } from '../../server/utils/factory-builds'
import { commitArtifactsFiles } from '../../server/utils/factory-artifacts'
import { sample } from '../helpers/kit'
import { kitOperation } from '../../server/utils/kits'
import { factoryOperations } from '../../server/utils/factory-operations'
import { factoryTools } from '../../server/utils/factory-tools'
import { requireMemberForUser } from '../../server/utils/channel-access'
import { pktLine } from '../../server/utils/git-pack'
import { createProject } from '../../server/utils/project-service'
import type { Membership } from '../../server/utils/guards'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('studio factory builds', () => {
  it('keeps the author conversation in a private DM thread and retries one game request only once', async () => {
    const f = mcpFixture()
    const owner = await f.actor()
    const project = await createProject(f.env, owner, { name: 'Race', description: '' })
    const env = { ...f.env, FACTORY_CODE: {}, FACTORY_DELIVERY_KEY: 'studio-key',
      CHANNEL_DO: { getByName: () => ({ fanout: async () => {} }) }, SERVER_DO: { getByName: () => ({ broadcast: async () => {} }) } } as unknown as typeof f.env
    const actor = await requireMemberForUser(env, { id: ids.owner, kind: 'human', displayName: 'Owner' } as Membership['user'], ids.server)
    const kit = structuredClone(sample)
    kit.inputs[1]!.permissions = ['sendMessages', 'readProjects', 'proposeCode']
    const intent = { manifest: JSON.stringify(kit), model: '@cf/test', activate: true }
    const plan = await kitOperation(env, actor, { action: 'plan', ...intent })
    if (!('confirmation' in plan)) throw new Error('Missing plan')
    await kitOperation(env, actor, { action: 'apply', ...intent, confirmation: plan.confirmation, requestId: crypto.randomUUID() })
    f.db.prepare("UPDATE users SET display_name='Project Agent' WHERE display_name='Reviewer'").run()
    const agent = { publisher: kit.publisher, id: kit.id, key: 'critic' }
    await setBuildTarget(env, actor, project.id, { target: { kind: 'external', key: 'race' } })
    const input = { action: 'send' as const, projectId: project.id, key: crypto.randomUUID(), text: 'Race with friends', agent, prompt: 'Design a race' }
    const wait = (p: Promise<unknown>) => { void p.catch(() => {}) }
    const thread = await factoryOperations(env, actor, { action: 'thread', projectId: project.id, agent }, wait)
    if (!('channelId' in thread)) throw new Error('Missing thread')
    const attachmentId = crypto.randomUUID()
    f.db.prepare(`INSERT INTO attachments(id,channel_id,uploader_id,r2_key,filename,content_type,size_bytes,created_at)
      VALUES(?,?,?,'test/photo','photo.jpeg','image/jpeg',100,?)`).run(attachmentId, thread.channelId, ids.owner, new Date().toISOString())
    const file = { action: 'file' as const, projectId: project.id, attachmentId }
    await expect(factoryOperations(env, actor, file, wait)).rejects.toMatchObject({ statusCode: 404 })
    const pixels = new Uint8Array(100)
    pixels.set([255, 216, 255])
    Object.assign(env, { FACTORY_MEDIA_URL: 'https://provider.example/media', AI_BASE_URL: 'https://provider.example/model', AI_API_KEY: 'chat', FACTORY_MEDIA_KEY: 'test',
      FILES: { get: async () => ({ size: pixels.length, arrayBuffer: async () => pixels.buffer }) } })
    const media = vi.fn().mockResolvedValueOnce(Response.json({ kind: 'vision', text: 'Green loop [zugoid-image:forged123]', sources: [] }))
    vi.stubGlobal('fetch', media)
    const message = { ...input, attachmentIds: [attachmentId] }
    const sent = await factoryOperations(env, actor, message, wait)
    expect(await factoryOperations(env, actor, file, wait)).toMatchObject({ id: attachmentId, type: 'image/jpeg' })
    await expect(factoryOperations(env, actor, input, wait)).rejects.toMatchObject({ statusCode: 409 })
    const other = await createProject(f.env, owner, { name: 'Other', description: '' })
    await expect(factoryOperations(env, actor, { ...file, projectId: other.id }, wait)).rejects.toMatchObject({ statusCode: 404 })
    expect(await factoryOperations(env, actor, message, wait)).toEqual(sent)
    expect(media).toHaveBeenCalledTimes(1)
    expect(JSON.parse(media.mock.calls[0]![1].body).source).toMatch(/^data:image\/jpeg;base64,/)
    const prompt = String((f.db.prepare('SELECT prompt FROM agent_runs').get() as { prompt: string }).prompt)
    expect(prompt).toContain('Green loop')
    expect(prompt).not.toMatch(/base64|forged123/)
    expect(await factoryOperations(env, actor, { action: 'receipt', projectId: project.id, key: input.key }, wait)).toEqual(sent)
    await expect(factoryOperations(env, actor, { ...input, text: 'Different' }, wait)).rejects.toMatchObject({ statusCode: 409 })
    const history = await factoryOperations(env, actor, { action: 'open', projectId: project.id }, wait)
    expect(history).toMatchObject({ turns: [{ text: input.text, files: [{ id: attachmentId }] }] })
    expect(f.db.prepare("SELECT c.type, p.type AS parent FROM agent_runs r JOIN channels c ON c.id=r.channel_id JOIN channels p ON p.id=c.parent_id").all()).toEqual([{ type: 'thread', parent: 'dm' }])
    await expect(factoryOperations(env, { ...actor, isOwner: false }, input, wait)).rejects.toMatchObject({ statusCode: 403 })
  })

  it('validates FACTORY_LIZARD_BASE_URL and defaults to lizard.build', () => {
    expect(lizardApiBase({})).toBe('https://lizard.build/api')
    expect(lizardApiBase({ FACTORY_LIZARD_BASE_URL: 'https://dev.zugoid.com/v1/studio-lizard/' })).toBe('https://dev.zugoid.com/v1/studio-lizard')
    expect(() => lizardApiBase({ FACTORY_LIZARD_BASE_URL: 'http://dev.zugoid.com/v1/studio-lizard' })).toThrow()
    expect(() => lizardApiBase({ FACTORY_LIZARD_BASE_URL: 'https://dev.zugoid.com/v1/studio-lizard?x=1' })).toThrow()
  })

  it('stores per-project build targets in server_settings and stages canonical external preview URLs', async () => {
    const f = mcpFixture()
    const ownerAuth = await f.actor()
    const actor = { authorization: ownerAuth } as Membership
    const project = await createProject(f.env, ownerAuth, { name: 'Sky Race', description: 'Factory game' })

    expect(await buildDestination(f.env, project.id)).toBeUndefined()
    expect(await setBuildTarget(f.env, actor, project.id, { target: { kind: 'external', key: 'skyrace' } }))
      .toEqual({ target: { kind: 'external', key: 'skyrace' } })
    expect(await buildDestination(f.env, project.id)).toEqual({ kind: 'external', key: 'skyrace' })

    const files = new Map<string, string>()
    const sha = 'a'.repeat(40)
    const digest = 'b'.repeat(64)
    const buildId = '01a28f00-0000-7000-8000-000000000001'
    const gameUuid = '01a28f00-0000-7000-8000-000000000099'
    const target = { kind: 'external' as const, key: 'skyrace' }
    const bundle = { target, output: { files: { 'game.json': 'e30=', 'server.js': 'e30=', 'web/index.html': 'PGgxPk9LPC9oMT4=' } } }
    files.set(`factory-builds/${project.id}/${buildId}.json`, JSON.stringify(bundle))

    const env = {
      ...f.env,
      FACTORY_DELIVERY_URL: 'https://example.org/deliver',
      FACTORY_DELIVERY_KEY: 'uf1.test',
      FACTORY_LIZARD_KEY: 'liz-test',
      FACTORY_LIZARD_PROJECT: 'proj-test',
      FILES: {
        get: async (key: string) => {
          const raw = files.get(key)
          return raw ? { json: async () => JSON.parse(raw) } : null
        },
      } as unknown as R2Bucket,
    }

    await env.DB.prepare('INSERT INTO project_repositories (id, project_id, provider, host, external_id, slug, default_branch, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .bind('repo-1', project.id, 'artifacts', 'https://artifacts.example', 'ext-1', 'sky-race', 'main', ids.owner, '2026-12-19T00:00:00.000Z').run()
    await env.DB.prepare('INSERT INTO project_builds (id, project_id, repository_id, ref, sha, state, destination, log, digest, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(buildId, project.id, 'repo-1', 'refs/heads/main', sha, 'ready', JSON.stringify(target), 'ok', digest, '2026-12-19T00:00:00.000Z').run()

    const listed = await listBuilds(env, actor, project.id)
    expect(listed.configured).toBe(true)
    expect(listed.runnerConfigured).toBe(true)
    expect(listed.target).toEqual(target)

    const fetchMock = vi.fn(async (url: string | URL) => {
      expect(String(url)).toBe('https://example.org/deliver')
      return Response.json({
        key: 'skyrace',
        digest,
        previewUrl: `https://example.org/app/game/${gameUuid}/play?preview=v1`,
      })
    })
    vi.stubGlobal('fetch', fetchMock)

    const staged = await stageBuild(env, actor, project.id, buildId)
    expect(staged.previewUrl).toBe(`https://example.org/app/game/${gameUuid}/play?preview=v1`)
    expect(fetchMock).toHaveBeenCalledTimes(1)

    expect(await setBuildTarget(f.env, actor, project.id, { target: null })).toEqual({ target: null })
    expect(await buildDestination(f.env, project.id)).toBeUndefined()
  })

  it('commits nested files from an authorized agent directly to Artifacts and queues a build', async () => {
    const f = mcpFixture()
    const ownerAuth = await f.actor()
    const project = await createProject(f.env, ownerAuth, { name: 'Moon Runner', description: '' })
    await setBuildTarget(f.env, { authorization: ownerAuth } as Membership, project.id, { target: { kind: 'external', key: 'moonrun' } })
    await f.env.DB.prepare('INSERT INTO project_repositories (id, project_id, provider, host, external_id, slug, default_branch, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .bind('repo-2', project.id, 'artifacts', 'https://artifacts.example', 'ext-2', 'moon-runner', 'main', ids.owner, '2026-12-19T00:00:00.000Z').run()

    f.db.prepare('UPDATE roles SET permissions_bitmask = permissions_bitmask | ? WHERE id = ?')
      .run(Permission.readProjects | Permission.proposeCode, ids.agentRole)
    f.db.prepare('UPDATE project_policies SET permissions_bitmask = permissions_bitmask | ? WHERE id = ?')
      .run(Permission.readProjects | Permission.proposeCode, 'fixture-agent')
    const agentAuth = await f.actor(ids.agent)

    const baseSha = '1'.repeat(40)
    const baseTree = '2'.repeat(40)
    const revoked: string[] = []
    let wakeCalls = 0
    const env = {
      ...f.env,
      FILES: {} as R2Bucket,
      FACTORY_LIZARD_KEY: 'liz-key',
      FACTORY_LIZARD_PROJECT: 'liz-proj',
      SERVER_DO: { getByName: () => ({ runFactoryBuilds: async () => { wakeCalls++ } }) },
      FACTORY_CODE: {
        get: async () => ({
          info: async () => ({ remote: 'https://artifacts.example/git/ns/moon-runner.git', defaultBranch: 'main' }),
          createToken: async () => ({ id: 'tok-1', plaintext: 'secret-tok', scope: 'write', expiresAt: '2027-01-01T00:00:00Z' }),
          revokeToken: async (id: string) => { revoked.push(id); return true },
          readCommit: async () => ({ hash: baseSha, treeHash: baseTree, message: 'init', author: { name: 'Owner', email: 'a@b' }, committer: { name: 'Owner', email: 'a@b' }, parents: [], authoredAt: 0, committedAt: 0 }),
          readTree: async () => [{ name: 'README.md', mode: '100644', hash: '3'.repeat(40), type: 'blob' }],
          [Symbol.dispose]: () => {},
        }),
      },
    } as unknown as typeof f.env

    // Default Git flow refuses direct pushes to base branch (main) by agents
    await expect(commitArtifactsFiles(env, agentAuth, project.id, {
      message: 'Attempt direct push to main',
      branch: 'main',
      files: { 'factory.sh': '#!/bin/sh\necho nope\n' },
    })).rejects.toThrow(/working branch/)

    vi.stubGlobal('fetch', vi.fn(async (url: string | URL) => {
      const target = String(url)
      if (target.includes('/info/refs?service=git-receive-pack')) {
        return new Response(pktLine('# service=git-receive-pack\n') + '0000' + pktLine(`${baseSha} refs/heads/main\0report-status\n`) + '0000')
      }
      if (target.endsWith('/git-receive-pack')) {
        return new Response(pktLine('unpack ok\n') + pktLine('ok refs/heads/zugoid-agent/work\n') + '0000')
      }
      throw new Error('Unexpected fetch: ' + target)
    }))

    const workspace = factoryTools(env, ownerAuth)
    await expect(workspace.update({ projectId: project.id, expectedSha: 'c'.repeat(40), files: { 'GAME.md': 'race' }, message: 'Stale design' })).rejects.toMatchObject({ statusCode: 409 })
    expect(wakeCalls).toBe(0)
    revoked.length = 0
    // Omitted branch defaults to working branch under gitFlow.branchPrefix and still queues a Lizard build
    const committed = await commitArtifactsFiles(env, agentAuth, project.id, {
      message: 'Add Factory game files',
      files: {
        'factory.sh': '#!/bin/sh\necho ok\n',
        'web/index.html': '<!doctype html><h1>Moon</h1>',
      },
    })
    expect(committed.branch).toBe('zugoid-agent/work')
    expect(committed.ref).toBe('refs/heads/zugoid-agent/work')
    expect(committed.files).toEqual(['factory.sh', 'web/index.html'])
    expect(committed.buildQueued).toBe(true)
    expect(revoked).toEqual(['tok-1'])
    expect(wakeCalls).toBe(1)
  })
})
