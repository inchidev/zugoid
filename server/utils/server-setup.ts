import type { AgentRun } from '../../shared/agent-execution'
import type { AuthorizationContext } from '../../shared/authorization'
import { newId, nowIso } from '../../shared/ids'
import { defaultModelProposalSchema, type DefaultModelProposal } from '../../shared/server-setup'
import { readServerSetting } from '../../shared/server-settings'
import type { ZugoidEnv } from '../../workers/env'
import { agentProviderCatalog } from './agent-providers'
import { fail } from './cf'

const setting = 'agents.defaultModel'

export async function canAssistSetup(env: ZugoidEnv, auth: AuthorizationContext) {
  const memberId = auth.principal.personalMemberId
  if (!memberId || auth.delegation?.by !== memberId) return false
  return Boolean(await env.DB.prepare('SELECT 1 FROM server WHERE owner_id=?').bind(memberId).first())
}

export async function prepareDefaultModel(env: ZugoidEnv, memberId: string, model: string) {
  const [previous, catalog] = await Promise.all([
    readServerSetting(env.DB, setting),
    agentProviderCatalog(env, { actorId: memberId }),
  ])
  const option = catalog.models.find(item => item.value === model)
  if (!option) fail(400, 'model_unavailable', 'Choose a configured model from the setup checklist')
  if (model === previous) fail(409, 'setting_unchanged', 'That is already the Server default')
  const previousLabel = catalog.models.find(item => item.value === (previous ?? catalog.defaultModel))?.label || previous || 'No default model'
  return { id: newId(), previous, previousLabel, model, label: option.label }
}

export async function modelProposals(env: ZugoidEnv, run: Pick<AgentRun, 'id' | 'status' | 'sourceMessageId'>): Promise<DefaultModelProposal[]> {
  if (!run.sourceMessageId || run.status !== 'completed') return []
  const rows = (await env.DB.prepare(`SELECT t.result_json AS result,
    EXISTS(SELECT 1 FROM audit_log a WHERE a.id=json_extract(t.result_json,'$.id') AND a.action='agent.default-model.apply') AS applied
    FROM agent_run_tools t WHERE t.run_id=? AND t.name='prepare_default_model' AND t.status='completed'
    ORDER BY t.created_at,t.call_id LIMIT 5`).bind(run.id).all<{ result: string; applied: number }>()).results
  return rows.flatMap(row => {
    const result = defaultModelProposalSchema.safeParse(JSON.parse(row.result))
    return result.success ? [{ ...result.data, applied: Boolean(row.applied) }] : []
  })
}

export async function applyDefaultModelProposal(env: ZugoidEnv, memberId: string, run: AgentRun, proposal: DefaultModelProposal) {
  if (proposal.applied) return
  const catalog = await agentProviderCatalog(env, { actorId: memberId })
  if (!catalog.models.some(item => item.value === proposal.model)) fail(409, 'model_unavailable', 'The proposed model is no longer available')
  const now = nowIso()
  const [write] = await env.DB.batch([
    env.DB.prepare(`INSERT INTO server_settings(key,value,updated_at)
      SELECT ?1,?2,?3 WHERE (SELECT value FROM server_settings WHERE key=?1) IS ?4
      AND EXISTS (SELECT 1 FROM server JOIN users ON users.id=server.owner_id WHERE owner_id=?5 AND users.status='active')
      AND NOT EXISTS (SELECT 1 FROM audit_log WHERE id=?6)
      ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at`)
      .bind(setting, proposal.model, now, proposal.previous, memberId, proposal.id),
    env.DB.prepare(`INSERT INTO audit_log(id,actor_id,action,target_type,target_id,meta_json,created_at)
      SELECT ?,?,'agent.default-model.apply','server',id,?,? FROM server WHERE changes()=1`)
      .bind(proposal.id, memberId, JSON.stringify({ runId: run.id, agentId: run.agentId, previous: proposal.previous, model: proposal.model }), now),
  ])
  if (write?.meta.changes) return
  if (!(await modelProposals(env, run)).some(item => item.id === proposal.id && item.applied)) {
    fail(409, 'setup_changed', 'The Server setting changed. Ask My agent for a fresh proposal')
  }
}
