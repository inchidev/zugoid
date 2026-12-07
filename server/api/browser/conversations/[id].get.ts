import { agentBrowserProfile } from '../../../utils/agent-conversation-browser'
import { requireAgentBrowserConversation } from '../../../utils/browser-account'

export default defineEventHandler(async event => {
  setHeader(event, 'Cache-Control', 'no-store')
  const channelId = getRouterParam(event, 'id')!
  const { env, userId, agentId } = await requireAgentBrowserConversation(event, channelId)
  return { profileId: await agentBrowserProfile(env.DB, channelId, userId, agentId) ?? null }
})
