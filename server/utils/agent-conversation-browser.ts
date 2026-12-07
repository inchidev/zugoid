import type { D1Database } from '@cloudflare/workers-types'
import { browserProfileId, type BrowserProfileId } from '../../shared/browser'
import { readServerSetting } from '../../shared/server-settings'

export function agentBrowserProfileKey(channelId: string, userId: string, agentId: string): string {
  return `browser.agent-conversation.${channelId}.${userId}.${agentId}`
}

export async function agentBrowserProfile(db: D1Database, channelId: string, userId: string, agentId: string): Promise<BrowserProfileId | undefined> {
  return browserProfileId.safeParse(await readServerSetting(db, agentBrowserProfileKey(channelId, userId, agentId))).data
}

export async function directBrowserConversationAgent(db: D1Database, channelId: string, userId: string) {
  return db.prepare(`SELECT peer.user_id AS id
    FROM channels c
    JOIN channel_members member ON member.channel_id=c.id AND member.user_id=?
    JOIN channel_members peer ON peer.channel_id=c.id AND peer.user_id<>member.user_id
    JOIN users u ON u.id=peer.user_id AND u.kind='agent' AND u.status='active'
    JOIN agents a ON a.user_id=u.id AND a.status='active'
    WHERE c.id=? AND c.type='dm'
      AND (SELECT count(*) FROM channel_members WHERE channel_id=c.id)=2`)
    .bind(userId, channelId).first<{ id: string }>()
}
