import { channelPath, type ChannelRef } from './paths'

export type ServerNavigationSection = 'chat' | 'inbox' | 'schedules' | 'tasks' | 'factory' | 'customers' | 'agents' | 'data' | 'media' | 'apps' | 'browser' | 'saved'

export const SERVER_NAVIGATION_LABELS: Record<ServerNavigationSection, string> = {
  inbox: 'Inbox',
  schedules: 'Scheduled',
  chat: 'Chat',
  tasks: 'Tasks',
  factory: 'Factory',
  customers: 'Customers',
  agents: 'Agents',
  saved: 'Saved',
  data: 'Data',
  media: 'Media',
  apps: 'Apps',
  browser: 'Browser',
}

export function isMobilePrimarySection(path: string): boolean {
  const section = serverNavigationSection(path)
  return section === 'inbox' || section === 'chat' || section === 'tasks' || section === 'data'
}

/** The Chat rail must not reopen an Agent DM remembered by an older Client. */
export function chatNavigationTarget(conversations: readonly ChannelRef[], lastId?: string): string {
  const last = conversations.find(channel => channel.id === lastId)
  const path = last ? channelPath(last) : '/channels'
  return path.startsWith('/agents/') ? '/channels' : path
}

/**
 * Resource routes retain their section. Tasks holds boards and Tasks, and Factory holds coding work:
 * Projects with repositories, and Runs.
 */
export function serverNavigationSection(path: string): ServerNavigationSection | null {
  const segment = path.split('/')[1]
  if (segment === 'channels') return 'chat'
  const next = path.split('/')[2]
  if (segment === 'tasks' || (segment === 'projects' && ['board', 'my-tasks', 'mark'].includes(next || ''))) return 'tasks'
  if (segment === 'projects' || segment === 'factory' || segment === 'runs') return 'factory'
  if (['data', 'databases', 'items'].includes(segment || '')) return 'data'
  // Mailboxes are a view of Customers.
  if (segment === 'customers' || segment === 'mail') return 'customers'
  if (segment === 'apps' || segment === 'gadgets') return 'apps'
  if (segment === 'inbox' || segment === 'schedules' || segment === 'agents' || segment === 'media' || segment === 'browser' || segment === 'saved') return segment
  return null
}

export function hasServerNavigationMenu(path: string): boolean {
  const section = serverNavigationSection(path)
  return section !== null && section !== 'schedules' && section !== 'saved'
}

/** The API paths of each section, for the Server's module switches: a section left out answers 404. */
const API_MODULE_SEGMENTS: Record<string, ServerNavigationSection> = {
  inbox: 'inbox',
  schedules: 'schedules',
  tasks: 'tasks', 'task-attachments': 'tasks', 'task-checklist': 'tasks', 'task-files': 'tasks', boards: 'tasks',
  projects: 'factory', runs: 'factory', factory: 'factory', 'code-environments': 'factory', 'git-connections': 'factory',
  'compute-nodes': 'factory', 'compute-agent': 'factory',
  customers: 'customers', mail: 'customers',
  agents: 'agents', 'personal-agent': 'agents', 'agent-runs': 'agents', 'agent-auth': 'agents',
  media: 'media',
  databases: 'data', 'database-fields': 'data', 'database-views': 'data', items: 'data',
  gadgets: 'apps', browser: 'browser',
}

/** The section an `/api/...` path belongs to, or null for the Server's own paths, which stay. */
export function apiModuleSection(path: string): ServerNavigationSection | null {
  if (!path.startsWith('/api/')) return null
  const segment = path.split('/')[2] ?? ''
  if (segment.startsWith('data')) return 'data'
  return API_MODULE_SEGMENTS[segment] ?? null
}
