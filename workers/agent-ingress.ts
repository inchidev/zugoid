import type { BrowserProfileId } from '../shared/browser'
import { isDmType } from '../shared/dm'
import { hasPermission, Permission } from '../shared/permissions'
import { asRpc, type ZugoidEnv } from './env'
import { inheritsParentChannel } from '../shared/channel-kinds'
import { agentBrowserProfile, directBrowserConversationAgent } from '../server/utils/agent-conversation-browser'
import { hiddenSections } from '../server/utils/server-theme'

type AgentIngressMessage = {
  messageId: string
  channelId: string
  authorId: string
  authorName: string
  content: string
  mentionIds: string[]
  mode?: 'queue' | 'steer'
  browserProfileId?: BrowserProfileId
  desktopLanguage?: import('../shared/desktop-agent').DesktopLanguage
  useSharedBrowser?: boolean
  /** An edit addresses only newly mentioned Agents; a DM's Agent already received the send. */
  edit?: boolean
}

type AgentReceiveMessage = Omit<AgentIngressMessage, 'mentionIds' | 'edit' | 'useSharedBrowser'> & {
  hasImages: boolean
}

/** Starts one durable reply workflow per addressed agent. D1 remains the routing authority. */
export async function signalAgentsForMessage(env: ZugoidEnv, message: AgentIngressMessage, started?: (runId: string | null) => void): Promise<void> {
  if (!env.AGENT_DO) return
  const image = await env.DB.prepare(
    "SELECT id FROM attachments WHERE message_id = ? AND (content_type LIKE 'image/%' OR content_type LIKE 'audio/%') LIMIT 1",
  ).bind(message.messageId).first<{ id: string }>()
  const hasImages = Boolean(image)
  if (!message.content.trim() && !hasImages) return
  const actor = await env.DB.prepare(
    `SELECT r.id as roleId, r.permissions_bitmask as permissions, w.owner_id as ownerId
     FROM users u
     JOIN roles r ON r.id = u.role_id
     CROSS JOIN server w
     WHERE u.id = ? AND u.status = 'active'`,
  ).bind(message.authorId).first<{ roleId: string; permissions: number; ownerId: string }>()
  if (!actor) return
  const isOwner = actor.ownerId === message.authorId
  const usesAgents = isOwner || hasPermission(actor.permissions, Permission.useAgents)
  // Agent access lets someone without Use agents reach one Agent. Without either, nothing wakes.
  const access = await env.DB.prepare(
    `SELECT DISTINCT agent_id as agentId FROM grants
     WHERE agent_id IS NOT NULL AND (member_id = ? OR role_id = ?) AND (expires_at IS NULL OR expires_at > ?)
       AND (project_id IS NULL OR project_id IN (SELECT id FROM projects WHERE archived_at IS NULL))`,
  ).bind(message.authorId, actor.roleId, new Date().toISOString()).all<{ agentId: string }>()
  const granted = new Set((access.results ?? []).map(row => row.agentId))
  if (!usesAgents && !granted.size) return

  const channel = await env.DB.prepare(
    'SELECT type, visibility, parent_id as parentId FROM channels WHERE id = ?',
  ).bind(message.channelId).first<{ type: string; visibility: string; parentId: string | null }>()
  if (!channel) return

  const accessChannelId = inheritsParentChannel(channel.type) && channel.parentId ? channel.parentId : message.channelId
  const accessChannel = accessChannelId === message.channelId
    ? channel
    : await env.DB.prepare(
        'SELECT type, visibility, parent_id as parentId FROM channels WHERE id = ?',
      ).bind(accessChannelId).first<{ type: string; visibility: string; parentId: string | null }>()
  if (!accessChannel) return

  const candidates = new Set(message.mentionIds)
  if (isDmType(accessChannel.type) && !message.edit) {
    const rows = await env.DB.prepare(
      `SELECT u.id
       FROM channel_members cm
       JOIN users u ON u.id = cm.user_id
       JOIN agents a ON a.user_id = u.id
       WHERE cm.channel_id = ? AND u.kind = 'agent' AND u.status = 'active' AND a.status = 'active'`,
    ).bind(accessChannelId).all<{ id: string }>()
    for (const row of rows.results ?? []) candidates.add(row.id)
  }
  if (!candidates.size) return

  const ids = [...candidates]
  const placeholders = ids.map(() => '?').join(',')
  const accessClause = accessChannel.visibility === 'private'
    ? `AND EXISTS (SELECT 1 FROM channel_members cm WHERE cm.channel_id = ? AND cm.user_id = u.id)`
    : ''
  const rows = await env.DB.prepare(
    `SELECT u.id, a.access
     FROM users u JOIN agents a ON a.user_id = u.id
     WHERE u.id IN (${placeholders}) AND u.kind = 'agent' AND u.status = 'active' AND a.status = 'active'
       AND u.id IN (SELECT user_id FROM space_members WHERE space_id = (SELECT space_id FROM channels WHERE id = ?))
     ${accessClause}`,
  ).bind(...ids, accessChannelId, ...(accessChannel.visibility === 'private' ? [accessChannelId] : [])).all<{ id: string; access: 'open' | 'granted' }>()
  // A granted-access Agent stays silent for people without access to it, as if not addressed.
  const addressed = (rows.results ?? []).filter(row => isOwner || granted.has(row.id) || (row.access === 'open' && usesAgents))

  let browserProfileId: BrowserProfileId | undefined
  if (!message.edit && (message.useSharedBrowser || message.browserProfileId) && accessChannel.type === 'dm' && addressed.length === 1) {
    const peer = await directBrowserConversationAgent(env.DB, accessChannelId, message.authorId)
    if (peer?.id === addressed[0]!.id) {
      const shared = message.useSharedBrowser ? await agentBrowserProfile(env.DB, accessChannelId, message.authorId, peer.id) : undefined
      const selected = message.browserProfileId ?? shared
      if (selected && !(await hiddenSections(env.DB)).includes('browser')) browserProfileId = selected
    }
  }
  if (message.desktopLanguage && (!usesAgents || accessChannel.type !== 'dm' || addressed.length !== 1)) {
    started?.(null)
    return
  }
  await Promise.allSettled(addressed.map(async ({ id }) => {
    const stub = asRpc<{
      receiveMessage: (input: AgentReceiveMessage) => Promise<string>
    }>(env.AGENT_DO.getByName(`agent:${id}`))
    try {
      const runId = await stub.receiveMessage({
        messageId: message.messageId,
        channelId: message.channelId,
        authorId: message.authorId,
        authorName: message.authorName,
        content: message.content,
        hasImages,
        desktopLanguage: message.desktopLanguage,
        mode: message.mode,
        browserProfileId,
      })
      started?.(runId)
    } catch {
      started?.(null)
      // Only a coarse notice is shared: admission errors may include private scope details.
      if (env.CHANNEL_DO) await asRpc<{ fanout: (event: unknown) => Promise<void> }>(env.CHANNEL_DO.getByName(`channel:${message.channelId}`)).fanout({
        t: 'agent.start_failed', agentId: id, initiatedBy: message.authorId,
        message: 'Agent could not start. Check its role, project access and model configuration.',
      })
    }
  }))
}
