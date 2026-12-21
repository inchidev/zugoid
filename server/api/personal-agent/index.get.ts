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
  const lastVoice = channel && personal && getQuery(event).desktop === '1'
    ? await env.DB.prepare(`SELECT c.id FROM channels c JOIN agent_runs r ON r.channel_id=c.id
        WHERE c.type='thread' AND c.parent_id=? AND c.archived_at IS NULL AND r.agent_id=? AND r.initiated_by=?
        AND json_extract(r.mandate_json,'$.desktopLanguage') IN ('ru','en') ORDER BY r.created_at DESC LIMIT 1`)
      .bind(channel.id, personal.agentId, member.user.id).first<{ id: string }>()
    : null
  return { ...(lastVoice ? { lastVoice: lastVoice.id } : {}), personal: personal ? { ...personal, channelId: channel?.id ?? null } : null, choices: personal ? [] : await personalAgentChoices(env, member) }
})
