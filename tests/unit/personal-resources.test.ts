import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { INIT_SQL } from '../../server/utils/db'
import { requireChannelAccessForMember, requireMemberForUser } from '../../server/utils/channel-access'
import { loadAuthorizationContext } from '../../server/utils/authorization'
import { searchDmMembers } from '../../server/utils/dm-search'
import { personalAgentInConversation } from '../../server/utils/personal-agent-access'
import { openPersonalAgent, personalAgentChoices } from '../../server/utils/personal-agent'
import { listSavedItems, removeSavedItem, saveItem } from '../../server/utils/saved-items'
import { applyDefaultModelProposal, canAssistSetup, prepareDefaultModel } from '../../server/utils/server-setup'
import type { AgentRun } from '../../shared/agent-execution'
import { DEFAULT_SPACE_ID } from '../../shared/spaces'
import type { ZugoidEnv } from '../../workers/env'
import { d1 } from '../helpers/sqlite-d1'

const serverId = '10000000-0000-4000-8000-000000000001'
const secondSpace = '20000000-0000-4000-8000-000000000002'
let sqlite: DatabaseSync
let env: ZugoidEnv

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:')
  sqlite.exec('PRAGMA foreign_keys=ON')
  sqlite.exec(INIT_SQL)
  sqlite.exec(`
    INSERT INTO server_identity(singleton,id) VALUES(1,'${serverId}');
    INSERT INTO roles(id,key,name,permissions_bitmask) VALUES('member-role','member','Member',48);
    INSERT INTO users(id,display_name,status,role_id,joined_at) VALUES
      ('owner','Owner','active','member-role','2026-12-01'), ('old-member','Old Member','active','member-role','2026-01-01'),
      ('pending','Pending','pending',NULL,NULL);
    INSERT INTO server(id,name,owner_id) VALUES('${serverId}','Test','owner');
    INSERT INTO spaces(id,name) VALUES('${secondSpace}','Studio');
    INSERT INTO space_members(space_id,user_id) VALUES('${secondSpace}','old-member');
  `)
  env = {
    DB: d1(sqlite), AI_BASE_URL: 'https://models.example.test/v1', AI_API_KEY: 'fixture', AI_MODEL: 'model-a',
  } as ZugoidEnv
})
afterEach(() => sqlite.close())

function member(id: string) {
  return requireMemberForUser(env, { id, kind: 'human', displayName: id, avatarR2Key: null }, serverId)
}

it('provisions one Agent and one DM for an existing Member when two tabs open at the same time', async () => {
  expect(sqlite.prepare('SELECT count(*) AS count FROM personal_agents').get()?.count).toBe(0)
  const actor = await member('old-member')
  const [first, second] = await Promise.all([openPersonalAgent(env, actor, secondSpace), openPersonalAgent(env, actor, secondSpace)])
  expect(second).toEqual(first)
  expect(first.spaceId).toBe(secondSpace)
  expect(sqlite.prepare("SELECT count(*) AS count FROM users WHERE kind='agent'").get()?.count).toBe(1)
  expect(sqlite.prepare('SELECT count(*) AS count FROM personal_agents').get()?.count).toBe(1)
  expect(sqlite.prepare("SELECT count(*) AS count FROM channels WHERE type='dm'").get()?.count).toBe(1)
  expect(sqlite.prepare('SELECT space_id AS id FROM space_members WHERE user_id=?').all(first.agentId)).toEqual([{ id: secondSpace }])
})

it('keeps a personal Agent private even from the Server Owner and revokes delegation when its Member is removed', async () => {
  const actor = await member('old-member')
  const personal = await openPersonalAgent(env, actor, DEFAULT_SPACE_ID)
  const load = (delegatedBy: string, kind: 'agent_runtime' | 'mcp' = 'agent_runtime') =>
    loadAuthorizationContext(env, { principalId: personal.agentId, credential: { kind }, delegatedBy })
  expect(await load('owner')).toBeNull()
  expect(await load('old-member', 'mcp')).toBeNull()
  expect(await load('old-member')).toMatchObject({ principal: { personalMemberId: 'old-member' } })
  expect(await searchDmMembers(env.DB, 'owner', 'My agent')).toEqual([])
  await expect(requireChannelAccessForMember(env, actor, personal.channelId)).resolves.toMatchObject({ frozen: false })
  await expect(requireChannelAccessForMember(env, await member('owner'), personal.channelId)).rejects.toMatchObject({ statusCode: 404 })
  expect(await personalAgentInConversation(env, 'old-member', personal.agentId, personal.channelId)).toBe(true)
  expect(await personalAgentInConversation(env, 'owner', personal.agentId, personal.channelId)).toBe(false)
  sqlite.exec("UPDATE users SET status='removed' WHERE id='old-member'")
  expect(await load('old-member')).toBeNull()
})

it('adopts only an unused Agent created by the Member and keeps its existing configuration', async () => {
  sqlite.exec(`INSERT INTO users(id,kind,display_name,status,role_id,joined_at) VALUES
    ('unused-agent','agent','Existing Helper','active','member-role','2026-12-01'),
    ('shared-agent','agent','Shared Helper','active','member-role','2026-12-01');
    INSERT INTO agents(user_id,model,instructions,created_by) VALUES
      ('unused-agent','model-a','Existing instructions','owner'),('shared-agent','model-a','','owner');
    INSERT INTO channels(id,name,type,visibility) VALUES ('used-channel','dm','dm','private');
    INSERT INTO channel_members(channel_id,user_id,joined_at) VALUES ('used-channel','shared-agent','2026-12-01');
  `)
  const owner = await member('owner')
  expect(await personalAgentChoices(env, owner)).toEqual([{ id: 'unused-agent', name: 'Existing Helper', spaceId: DEFAULT_SPACE_ID }])
  await expect(openPersonalAgent(env, owner, undefined, 'shared-agent')).rejects.toMatchObject({ statusCode: 409 })
  const adopted = await openPersonalAgent(env, owner, undefined, 'unused-agent')
  expect(adopted.agentId).toBe('unused-agent')
  expect(await openPersonalAgent(env, owner, undefined, 'unused-agent')).toEqual(adopted)
  expect(sqlite.prepare("SELECT instructions,access FROM agents WHERE user_id='unused-agent'").get())
    .toEqual({ instructions: 'Existing instructions', access: 'granted' })
})

it('checks current target access and keeps Saved private when a private conversation disappears', async () => {
  const actor = await member('old-member')
  const { channelId } = await openPersonalAgent(env, actor, DEFAULT_SPACE_ID)
  sqlite.prepare('INSERT INTO messages(id,channel_id,author_id,content,created_at) VALUES (?,?,?,?,?)')
    .run('saved-message', channelId, 'old-member', 'Private note', '2026-12-01')
  const target = { kind: 'message' as const, id: 'saved-message' }
  await saveItem(env, actor, target)
  await saveItem(env, actor, target)
  const owner = await member('owner')
  await expect(saveItem(env, owner, target)).rejects.toMatchObject({ statusCode: 404 })
  expect((await listSavedItems(env, owner, 1)).items).toEqual([])
  expect((await listSavedItems(env, actor, 1)).items).toMatchObject([{ ...target, resource: { title: 'Private note' } }])
  sqlite.prepare('DELETE FROM channel_members WHERE channel_id=? AND user_id=?').run(channelId, 'old-member')
  expect((await listSavedItems(env, actor, 1)).items).toMatchObject([{ ...target, resource: null }])
  await removeSavedItem(env, actor, target)
  expect((await listSavedItems(env, actor, 1)).items).toEqual([])
})

it('prepares a model change only for the Owner’s personal Agent and applies a reviewed value once', async () => {
  const owner = await member('owner')
  const personal = await openPersonalAgent(env, owner, DEFAULT_SPACE_ID)
  const auth = await loadAuthorizationContext(env, { principalId: personal.agentId, credential: { kind: 'agent_runtime' }, delegatedBy: 'owner' })
  expect(await canAssistSetup(env, auth!)).toBe(true)
  const other = await openPersonalAgent(env, await member('old-member'), DEFAULT_SPACE_ID)
  const otherAuth = await loadAuthorizationContext(env, { principalId: other.agentId, credential: { kind: 'agent_runtime' }, delegatedBy: 'old-member' })
  expect(await canAssistSetup(env, otherAuth!)).toBe(false)

  const proposal = { ...await prepareDefaultModel(env, 'owner', 'model-a'), applied: false }
  const run = { id: 'model-run', agentId: personal.agentId, status: 'completed', sourceMessageId: 'request' } as AgentRun
  expect(sqlite.prepare("SELECT value FROM server_settings WHERE key='agents.defaultModel'").get()).toBeUndefined()
  await applyDefaultModelProposal(env, 'owner', run, proposal)
  expect(sqlite.prepare("SELECT value FROM server_settings WHERE key='agents.defaultModel'").get()?.value).toBe('model-a')
  expect(sqlite.prepare('SELECT actor_id AS actor, action FROM audit_log WHERE id=?').get(proposal.id))
    .toEqual({ actor: 'owner', action: 'agent.default-model.apply' })

  sqlite.exec("UPDATE server_settings SET value='new-choice' WHERE key='agents.defaultModel'")
  await expect(applyDefaultModelProposal(env, 'owner', run, { ...proposal, id: crypto.randomUUID() })).rejects.toMatchObject({ statusCode: 409 })
  expect(sqlite.prepare("SELECT value FROM server_settings WHERE key='agents.defaultModel'").get()?.value).toBe('new-choice')
})
