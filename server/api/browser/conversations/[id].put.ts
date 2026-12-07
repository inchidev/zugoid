import { z } from 'zod'
import { browserProfileId } from '../../../../shared/browser'
import { writeServerSetting } from '../../../../shared/server-settings'
import { agentBrowserProfileKey } from '../../../utils/agent-conversation-browser'
import { requireAgentBrowserConversation } from '../../../utils/browser-account'
import { requireBrowserProfile } from '../../../utils/browser-session'
import { parseBody } from '../../../utils/validate'

const input = z.object({ profileId: browserProfileId.nullable() }).strict()

export default defineEventHandler(async event => {
  setHeader(event, 'Cache-Control', 'no-store')
  const channelId = getRouterParam(event, 'id')!
  const { env, userId, agentId } = await requireAgentBrowserConversation(event, channelId)
  const { profileId } = parseBody(input, await readBody(event))
  const key = agentBrowserProfileKey(channelId, userId, agentId)
  if (profileId) {
    await requireBrowserProfile(env, userId, profileId)
    await writeServerSetting(env.DB, key, profileId)
  } else {
    await env.DB.prepare('DELETE FROM server_settings WHERE key=?').bind(key).run()
  }
  return { profileId }
})
