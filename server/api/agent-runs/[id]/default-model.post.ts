import { z } from 'zod'
import { getServerId } from '../../../../shared/server-id'
import { findAgentRun, runAuthorization } from '../../../utils/agent-run-service'
import { requireRunReader } from '../../../utils/agent-tool-security'
import { requireChannelAccessForMember } from '../../../utils/channel-access'
import { cf, fail } from '../../../utils/cf'
import { requireHumanMember } from '../../../utils/guards'
import { applyDefaultModelProposal, canAssistSetup, modelProposals } from '../../../utils/server-setup'
import { parseBody } from '../../../utils/validate'

const bodySchema = z.object({ proposalId: z.uuid() }).strict()

export default defineEventHandler(async event => {
  setHeader(event, 'Cache-Control', 'private, no-store')
  const { env } = cf(event)
  const actor = await requireHumanMember(event, await getServerId(env.DB))
  if (!actor.isOwner) fail(403, 'forbidden', 'Only the Server Owner can change the default model')
  const run = await findAgentRun(env, getRouterParam(event, 'id')!)
  if (!run) fail(404, 'not_found', 'Run not found')
  requireRunReader(run, actor.user.id)
  await requireChannelAccessForMember(env, actor, run.channelId)
  const { proposalId } = parseBody(bodySchema, await readBody(event))
  const proposal = (await modelProposals(env, run)).find(item => item.id === proposalId)
  if (!proposal || !await canAssistSetup(env, await runAuthorization(env, run))) fail(404, 'not_found', 'Setup proposal not found')
  await applyDefaultModelProposal(env, actor.user.id, run, proposal)
  return { applied: true }
})
