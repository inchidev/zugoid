import { getServerId } from '../../../shared/server-id'
import { cf } from '../../utils/cf'
import { requireHumanMember } from '../../utils/guards'
import { findPersonalAgent, personalAgentChannel, personalAgentChoices } from '../../utils/personal-agent'

export default defineEventHandler(async event => {
  setHeader(event, 'Cache-Control', 'private, no-store')
  const { env } = cf(event)
  const member = await requireHumanMember(event, await getServerId(env.DB))
  const personal = await findPersonalAgent(env, member.user.id)
  const channel = personal?.spaceId ? await personalAgentChannel(env, member.user.id, personal.agentId, personal.spaceId) : null
  return { personal: personal ? { ...personal, channelId: channel?.id ?? null } : null, choices: personal ? [] : await personalAgentChoices(env, member) }
})
