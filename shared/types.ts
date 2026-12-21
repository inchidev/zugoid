import type { JSONContent } from '@tiptap/core'
import type { DatabaseFieldType, DatabaseValue, DatabaseViewConfig, DatabaseViewLayout } from './database'
import type { ServerTheme } from './server-theme'
import type { TaskStatus } from './task-status'

export type { TaskStatus } from './task-status'

export type PresenceStatus = 'online' | 'idle' | 'offline'
export type UserStatus = 'pending' | 'active' | 'removed'
export type UserKind = 'human' | 'agent'
export type ChannelType = 'text' | 'thread' | 'dm' | 'conversation'
export type ChannelSection = 'chat' | 'customers'
export type ChannelVisibility = 'server' | 'private'

export type PublicUser = {
  id: string
  kind: UserKind
  displayName: string
  avatarR2Key: string | null
}

export type PrivateChannelMemberDTO = {
  user: PublicUser
  status: UserStatus
}

export type AgentDTO = {
  /** Older Server responses may omit this field. */
  roleId?: string | null
  harness?: 'think' | 'pi'
  id: string
  displayName: string
  avatarR2Key: string | null
  model: string
  instructions: string
  status: 'active' | 'paused'
  lastActiveAt: string | null
  createdAt: string
  updatedAt: string
}

export type TaskAgentDTO = Pick<AgentDTO, 'id' | 'displayName' | 'avatarR2Key' | 'status'>

export type AgentApprovalDTO = {
  executionId: string
  action: string
  summary: string
  input: unknown
  risk?: 'low' | 'medium' | 'high'
}

export type AgentTurnDTO = {
  submissionId: string
  agentId: string
  channelId: string
  sourceMessageId: string
  initiatedBy: string
  status: 'queued' | 'thinking' | 'tool' | 'waiting_approval'
  detail: string | null
  approval: AgentApprovalDTO | null
  createdAt: string
  updatedAt: string
}

/**
 * An Agent's answer while it is being written. It lives only in the conversation's memory and on the
 * socket; the finished message replaces it. `text` is the current turn: a tool call starts a new one.
 */
export type AgentStreamDTO = {
  runId: string
  author: PublicUser
  text: string
  startedAt: string
}

export type TaskPriority = 'low' | 'normal' | 'high' | 'urgent'

export type TaskLabelDTO = {
  id: string
  boardId: string
  name: string
  color: string
  position: number
  createdAt: string
  updatedAt: string
}

export type TaskChecklistItemDTO = {
  id: string
  taskId: string
  title: string
  completed: boolean
  position: number
  createdBy: string
  createdAt: string
  updatedAt: string
}

export type TaskAttachmentDTO = AttachmentDTO & {
  taskId: string
  uploaderId: string
  createdAt: string
  role: 'file' | 'recording' | 'frame'
  /** The recording a frame was cut from. */
  sourceId: string | null
  /** A recording's clips, or where a frame comes from. */
  marks: unknown
}

export type TaskDTO = {
  parentTaskId: string | null
  subtaskTotal: number
  subtaskCompleted: number
  projectId?: string | null
  id: string
  number: number
  boardId: string
  title: string
  description: string
  status: TaskStatus
  priority: TaskPriority
  dueAt: string | null
  position: number
  /** The responsible member, human or agent. */
  assigneeId: string | null
  channelId: string | null
  environmentId?: string | null
  /** Hidden channel for the task's discussion; null until someone opens it. */
  discussionChannelId: string | null
  /** The image attachment shown on the Task's card. */
  coverAttachmentId: string | null
  hasRecording: boolean
  createdBy: string
  factoryState?: string | null
  resultSummary: string | null
  resultDetails: string | null
  lastError: string | null
  archivedAt: string | null
  createdAt: string
  updatedAt: string
  labels: TaskLabelDTO[]
  checklistTotal: number
  checklistCompleted: number
  dependencyIds: string[]
  attachmentCount: number
}

export type TaskRelationDTO = Pick<TaskDTO, 'id' | 'number' | 'title' | 'boardId' | 'projectId' | 'status' | 'priority' | 'assigneeId' | 'archivedAt'>

export type TaskDetailDTO = TaskDTO & {
  parent: TaskRelationDTO | null
  subtasks: TaskRelationDTO[]
  checklist: TaskChecklistItemDTO[]
  attachments: TaskAttachmentDTO[]
  /** The chat message the task was created from, as this viewer may see it. */
  source?: TaskSourceDTO | null
}

/**
 * `restricted`: the viewer cannot read the source conversation and sees nothing about it.
 * `deleted`: the message is gone; the conversation is still linked.
 */
export type TaskSourceDTO =
  | { state: 'available'; channelName: string; path: string; authorName: string | null; excerpt: string }
  | { state: 'deleted'; channelName: string; path: string }
  | { state: 'restricted' }

/** A task created from a message in the conversation being viewed. */
export type TaskSourceLinkDTO = {
  taskId: string; number: number; title: string; messageId: string
  status: TaskStatus
  /** An agent Run for this Task is queued or running. */
  working: boolean
  pullUrl: string | null
  previewUrl: string | null
}

/** A Task form prefilled from a chat message. */
export type TaskMessageDraftDTO = { messageId: string; channelName: string; authorName: string | null; title: string; description: string }

export type TaskBoardDTO = {
  id: string
  /** The Project this board belongs to; its Tasks' Project comes from here. */
  projectId: string | null
  name: string
  position: number
  createdBy: string
  archivedAt: string | null
  createdAt: string
  updatedAt: string
  labels: TaskLabelDTO[]
  tasks: TaskDTO[]
}

export type DatabaseFieldDTO = {
  id: string
  databaseId: string
  name: string
  type: DatabaseFieldType
  options: string[]
  /** Optional color token per select/multi-select option. */
  optionColors?: Record<string, import('./database').DatabaseOptionColor>
  /** The database a relation field points at; null for every other type. */
  relation: { databaseId: string } | null
  position: number
  createdAt: string
  updatedAt: string
}

/** What a relation value shows: the linked record's title and where it lives. */
export type LinkedRecordDTO = {
  id: string
  databaseId: string
  title: string
}

export type DatabaseItemDTO = {
  id: string
  databaseId: string
  title: string
  icon?: string | null
  cover?: string | null
  hasContent?: boolean
  position: number
  version: number
  createdBy: string
  createdAt: string
  updatedAt: string
  values: Record<string, DatabaseValue>
}

export type DatabaseDTO = {
  storeId?: string
  id: string
  name: string
  position: number
  createdBy: string
  archivedAt: string | null
  createdAt: string
  updatedAt: string
  fields: DatabaseFieldDTO[]
  items: DatabaseItemDTO[]
}

export type DatabaseViewDTO = {
  id: string
  databaseId: string
  name: string
  layout: DatabaseViewLayout
  config: DatabaseViewConfig
  position: number
  version: number
  createdBy: string
  createdAt: string
  updatedAt: string
}

export type DatabaseViewSummaryDTO = Pick<DatabaseViewDTO, 'id' | 'databaseId' | 'name' | 'layout' | 'position'>

export type DatabasePageDTO = {
  database: Omit<DatabaseDTO, 'items'>
  views: DatabaseViewDTO[]
  view: DatabaseViewDTO
  items: DatabaseItemDTO[]
  total: number
  page: number
  pageSize: number
  /** Total records per board group. The empty key represents records without a value. */
  groupCounts?: Record<string, number>
  /** Every record the loaded records' relation fields point at, by id. */
  linked: Record<string, LinkedRecordDTO>
  /** Every attachment referenced by media fields of the loaded records, by attachment id. */
  attachments?: Record<string, import('./data-items').ItemAttachmentDTO>
}

export type DocumentDTO = {
  id: string
  title: string
  content: string
  position: number
  version: number
  createdBy: string
  createdAt: string
  updatedAt: string
}

export type DocumentSummaryDTO = Omit<DocumentDTO, 'content'>

export const CanvasNodeKinds = ['note', 'text', 'image', 'item', 'task', 'database', 'frame', 'draw'] as const
export type CanvasNodeKind = (typeof CanvasNodeKinds)[number]
export const CanvasNodeColors = ['neutral', 'orange', 'blue', 'green', 'red', 'purple', 'teal'] as const
export type CanvasNodeColor = (typeof CanvasNodeColors)[number]

export type CanvasNodeMeta = {
  /** For image nodes */
  attachmentId?: string
  url?: string
  thumbUrl?: string | null
  filename?: string
  alt?: string
  /** For item (Page / Record / Canvas) nodes */
  targetItemId?: string
  /** For task nodes */
  targetTaskId?: string
  /** For embedded database / view nodes */
  targetDatabaseId?: string
  targetViewId?: string | null
  /** A Desktop window stores a fingerprint, never the source title or URL. */
  desktop?: { salt: string; key: string }
  /** For frame/group nodes */
  label?: string
  /** For freehand draw strokes (points relative to node x,y as [x, y, pressure?]) */
  points?: Array<[number, number] | [number, number, number]>
  strokeWidth?: number
  strokeColor?: string
  /** Resolved live preview metadata from the server (never persisted in DB) */
  resolved?: {
    title: string
    subtitle?: string
    icon?: string | null
    cover?: string | null
    status?: string
    path: string
    kind?: string
    databaseId?: string
    viewId?: string
  } | null
}

export type CanvasNodeDTO = {
  id: string
  canvasId: string
  kind: CanvasNodeKind
  content: string
  x: number
  y: number
  width: number
  height: number
  color: CanvasNodeColor
  meta: CanvasNodeMeta
  version: number
  createdBy: string
  createdAt: string
  updatedAt: string
}

export type CanvasEdgeDTO = {
  id: string
  canvasId: string
  fromNodeId: string
  toNodeId: string
  label?: string | null
  sourceHandle?: string | null
  targetHandle?: string | null
  createdBy: string
  createdAt: string
}

export type CanvasDTO = {
  id: string
  title: string
  position: number
  version: number
  createdBy: string
  createdAt: string
  updatedAt: string
  nodes: CanvasNodeDTO[]
  edges: CanvasEdgeDTO[]
}

export type CanvasSummaryDTO = Omit<CanvasDTO, 'nodes' | 'edges'> & {
  nodeCount: number
}

export type DatabaseSummaryDTO = Pick<DatabaseDTO, 'id' | 'storeId' | 'name' | 'archivedAt'> & {
  itemCount: number
  views: DatabaseViewSummaryDTO[]
}

export type DataBookmarkTargetType = 'database_view' | 'item'

export type DataBookmarkDTO = {
  targetType: DataBookmarkTargetType
  targetId: string
  position: number
  createdAt: string
}

export type DataResourcesDTO = {
  items: import('./data-items').DataItemSummary[]
  databases: DatabaseSummaryDTO[]
  documents: DocumentSummaryDTO[]
  canvases: CanvasSummaryDTO[]
  bookmarks: DataBookmarkDTO[]
}

export type MailboxPermission = 'read' | 'send' | 'manage'
export type MailThreadStatus = 'inbox' | 'archive' | 'spam' | 'trash'

export type MailboxDTO = {
  channelId: string
  address: string
  displayName: string
  enabled: boolean
  permission: MailboxPermission
  unreadCount: number
  /** Whether outbound email can carry attachments: the Server has file storage. */
  attachments?: boolean
}

export type CustomerConversationStatus = 'open' | 'waiting' | 'resolved' | 'spam' | 'trash'

/** A person the team deals with, as Customers lists them. */
export type CustomerContactDTO = {
  id: string
  spaceId: string
  name: string
  /** The Member, human or Agent, who looks after this Contact. */
  ownerId: string | null
  /** Its email Identities, verified ones first. */
  emails: Array<{ address: string; verified: boolean }>
  /** Companies it works or worked in, current ones first. */
  companies: CustomerContactCompanyDTO[]
  firstSeenAt: string
  lastSeenAt: string | null
  lastContactedAt: string | null
  /** Conversations in Sources the viewer can read. */
  conversationCount: number
}

export type CustomerContactCompanyDTO = {
  id: string
  name: string
  title: string
  current: boolean
  /** `domain`: by a verified email on the Company's domain; `member`: set by a person or an Agent. */
  linkedBy: 'domain' | 'member'
}

/** An organization Contacts work in. */
export type CustomerCompanyDTO = {
  id: string
  spaceId: string
  name: string
  ownerId: string | null
  domains: string[]
  /** Contacts who currently work there. */
  contactCount: number
  createdAt: string
}

/** Where Customer Conversations come from. */
export type CustomerSourceKind = 'mailbox' | 'widget' | 'telegram'

/** One Customer Conversation on a Contact, from a Source the viewer can read. */
export type CustomerConversationDTO = {
  channelId: string
  sourceChannelId: string
  sourceKind: CustomerSourceKind
  sourceName: string
  subject: string
  status: CustomerConversationStatus
  lastMessageAt: string
}

/** A chat on a website, as the team sees it. */
export type CustomerWidgetDTO = {
  channelId: string
  spaceId: string
  publicId: string
  name: string
  sites: string[]
  greeting: string
  enabled: boolean
  /** The `<script>` line a site adds. Changing the sites never changes it. */
  embedCode: string
  /** Conversations that are open or waiting. */
  openCount: number
  /** The viewer answers it: a channel member. */
  member: boolean
  /** The viewer is the Owner or has Manage server. */
  canManage: boolean
}

/** A Telegram bot as the team sees it. Its token never leaves the Server. */
export type CustomerTelegramBotDTO = {
  channelId: string
  spaceId: string
  botId: string
  /** Without the @. */
  username: string
  /** `webhook`: Telegram calls the Server; `polling`: the Server asks Telegram. */
  updates: 'webhook' | 'polling'
  /** The Bot API address the Server talks to. */
  apiBase: string
  greeting: string
  enabled: boolean
  /** What Telegram last refused, in its words, until updates work again. */
  lastError: string | null
  /** Conversations that are open or waiting. */
  openCount: number
  /** The viewer answers it: a channel member. */
  member: boolean
  /** The viewer is the Owner or has Manage server. */
  canManage: boolean
}

/** One Conversation in a Widget's or a Telegram bot's list. */
export type CustomerSourceConversationDTO = {
  channelId: string
  sourceChannelId: string
  contactId: string | null
  contactName: string
  status: CustomerConversationStatus
  assigneeId: string | null
  lastMessageAt: string
  preview: string
}

/**
 * Where a message in a Customer Conversation stands. `direction` is null for an internal note,
 * which never leaves; an outbound one is `pending` until its Source took it.
 */
export type CustomerDeliveryDTO = {
  direction: 'inbound' | 'outbound' | null
  status: 'received' | 'pending' | 'sent' | 'failed' | null
}

/** Who a Widget Conversation is with. A typed name or email is a claim nobody verified. */
export type CustomerVisitorDTO = {
  claimedName: string | null
  claimedEmail: string | null
  country: string | null
  userAgent: string | null
  lastSeenAt: string
}

/** Who a Telegram Conversation is with, as Telegram names them. */
export type CustomerTelegramUserDTO = {
  userId: string
  name: string
}

/** A Conversation's header. Its messages are its channel's, read like any other. */
export type CustomerConversationDetailDTO = {
  conversation: CustomerSourceConversationDTO & { sourceName: string; sourceKind: CustomerSourceKind; spaceId: string }
  visitor: CustomerVisitorDTO | null
  telegram: CustomerTelegramUserDTO | null
  /** An Email Conversation's thread: its subject and the addresses in it. */
  email: { subject: string; participants: string[] } | null
  /** The viewer can reply, add notes and change the status. */
  canReply: boolean
}

/** What a Visitor reads: only messages that were sent to them or by them. */
export type WidgetVisitorMessageDTO = {
  id: string
  direction: 'inbound' | 'outbound'
  content: string
  /** A team member's display name on a reply; nothing on the Visitor's own. */
  authorName: string | null
  createdAt: string
  /** Pictures and voice; the frame reads each from the Widget's files route with its token. */
  attachments: WidgetVisitorFileDTO[]
}

export type WidgetVisitorFileDTO = {
  id: string
  filename: string
  contentType: string
  width: number | null
  height: number | null
}

export type MailHistoryPageDTO = {
  messages: Array<MessageDTO & { subject: string; readGeneration: number; unread: boolean }>
  nextCursor: string | null
}

export type MailThreadDTO = {
  contactId?: string | null
  contactName?: string | null
  unreadCount?: number
  channelId: string
  mailboxChannelId: string
  subject: string
  status: MailThreadStatus
  participants: string[]
  preview: string
  lastMessageAt: string
  unread: boolean
}

/** What an Email Conversation adds to its message: who it went to and how delivery went. */
export type MessageEmailDTO = {
  direction: 'inbound' | 'outbound'
  fromAddress: string
  fromName: string | null
  to: string[]
  cc: string[]
  bcc: string[]
  replyTo?: string[]
  deliveryStatus: 'received' | 'pending' | 'sent' | 'failed'
  /** Why the last delivery attempt failed, when it did. */
  deliveryError: string | null
  deliveryUncertain?: boolean
  /** The Server can look for a formatted body in the stored original. */
  hasOriginal?: boolean
  /** Inbound mail whose sender could not be confirmed. Absent otherwise. */
  authWarning?: 'failed' | 'unverified'
  /** `markdown` was sent as HTML; `content` is its text alternative. */
  format?: 'text' | 'markdown'
}

export type MailMessageDTO = MessageDTO & {
  email: MessageEmailDTO | null
}

/** An email being written, visible only to its author. A reply draft has a `threadId`. */
export type MailDraftDTO = {
  id: string
  mailboxChannelId: string
  threadId: string | null
  /** The conversation's subject, for a reply draft. */
  threadSubject: string | null
  to: string[]
  cc: string[]
  bcc: string[]
  subject: string
  content: string
  format: 'text' | 'markdown'
  attachments: AttachmentDTO[]
  updatedAt: string
}

export type MailThreadPageDTO = {
  threads: MailThreadDTO[]
  /** Pass as `before` to load older conversations; null when there are none. */
  nextCursor: string | null
}

export type MailSettingsDTO = {
  configured: boolean
  domains: Array<{
    id: string
    domain: string
    appHostname: string
  }>
  sendingBound: boolean
  mailboxes: Array<MailboxDTO & { domainId: string, conversationCount: number, access: Array<{ userId: string; permission: MailboxPermission }> }>
}

export type SessionUser = PublicUser & {
  /** The sign-in name. Null only where a session has no Account, such as a device key. */
  username: string | null
  /** The sign-in name as its holder typed it, for showing. */
  displayUsername: string | null
  /** Null when the Account has no email. */
  email: string | null
  status: UserStatus
  onboardingRequired: boolean
}

export type AccountEmailStatus = {
  /** Null when the Account has no email. */
  email: string | null
  emailVerified: boolean
  /** Added but not confirmed. It counts for nothing yet. */
  pendingEmail: string | null
  /** This Server can send mail right now, so a pending address can be confirmed. */
  mailReady: boolean
  managedByAccess: boolean
}

export type RegistrationMode = 'open' | 'invite_only'
export type AuthMode = 'builtin' | 'access'
export type AuthLoginMethod = 'password' | 'github' | 'google' | 'twitter' | 'linkedin'
export type AuthCredentialProvider = Exclude<AuthLoginMethod, 'password'> | 'turnstile'

export type PublicAuthConfig = {
  mode: AuthMode
  registrationMode: RegistrationMode
  /** Someone without an invite can create an Account here, by password or a social provider. */
  signupEnabled: boolean
  /** Someone without an invite can sign up with a password: open registration, working mail and Turnstile. */
  emailSignupEnabled: boolean
  /** Someone with an invite can sign up with a username and password. Never needs mail. */
  inviteSignupEnabled: boolean
  passwordResetEnabled: boolean
  methods: Record<AuthLoginMethod, boolean>
  turnstile: { enabled: boolean; siteKey: string | null }
}

export type RichTextDocument = JSONContent & {
  type: 'doc'
}

export type PublicOnboardingConfig = {
  revisionId: string | null
  version: number
  privacy: RichTextDocument | null
  terms: RichTextDocument | null
  rules: RichTextDocument | null
  acceptanceRequired: boolean
  publishedAt: string | null
}

export type AuthProviderAdminDTO = {
  provider: AuthCredentialProvider
  enabled: boolean
  configured: boolean
  effective: boolean
  source: 'deployment' | 'database' | 'missing'
  publicKey: string | null
  secretReadable: boolean
}

export type AuthSettingsAdminDTO = PublicAuthConfig & {
  email: {
    binding: boolean
    sender: string | null
    senderName: string | null
    verificationReady: boolean
    senderManagedByDeployment: boolean
  }
  providers: Record<AuthCredentialProvider, AuthProviderAdminDTO>
}

/** LiveKit for Live, as the Owner sees it. The API secret is never sent back. */
export type LiveKitSettingsAdminDTO = {
  configured: boolean
  source: 'deployment' | 'database' | 'missing'
  url: string | null
  apiKey: string | null
  /** False when a saved secret no longer opens with this Server's key. */
  secretReadable: boolean
}

/** Which media plane a Live room uses, and where a LiveKit client connects. */
export type LiveProvider = 'realtimekit' | 'livekit'

export type RealtimeKitSettingsAdminDTO = {
  configured: boolean
  source: 'deployment' | 'database' | 'missing'
  accountId: string | null
  appId: string | null
  apiTokenConfigured: boolean
  secretReadable: boolean
  hostPreset: string
  participantPreset: string
  /** Settings saved before hosts and participants had separate presets; reconnecting splits them. */
  sharedPreset: boolean
  /** Live uses the Server's kept Cloudflare access rather than a pasted token. */
  serverAccess?: boolean
}

export type AttachmentDTO = {
  id: string
  filename: string
  contentType: string
  sizeBytes: number
  width: number | null
  height: number | null
  url: string
}

export type ReactionDTO = {
  emoji: string
  count: number
  me: boolean
}

export type MessagePinDTO = {
  pinnedBy: PublicUser
  pinnedAt: string
}

export type ReplyPreviewDTO = {
  id: string
  authorId: string
  content: string
  attachmentCount: number
  deleted: boolean
}

export type MessageDTO = {
  id: string
  channelId: string
  serverId: string
  author: PublicUser
  content: string
  replyTo: ReplyPreviewDTO | null
  /** Members mentioned directly. */
  mentions: string[]
  /** Roles whose mention reached at least one Member. */
  roleMentions?: string[]
  attachments: AttachmentDTO[]
  reactions: ReactionDTO[]
  pin: MessagePinDTO | null
  threadId: string | null
  editedAt: string | null
  deletedAt: string | null
  createdAt: string
  clientId?: string
  deliveryState?: 'uploading' | 'sending' | 'failed'
  /** Only in a Customer Conversation: whether it came in, went out, or is a note. */
  customer?: CustomerDeliveryDTO
  /** Only in an Email Conversation: the protocol facts of the email this message is. */
  email?: MessageEmailDTO | null
}

export type MessageSearchChannelDTO = {
  id: string
  name: string
  type: ChannelType
  parentId: string | null
  parentMessageId: string | null
  /** The channel name or DM title; for a thread, its parent conversation's. */
  title: string
  /** App path of the conversation or thread holding the hit. */
  path: string
  /** The hit's channel (or a Thread's parent) is archived: still readable, closed to new activity. */
  archived?: boolean
}

export type MessageSearchHitDTO = {
  id: string
  channel: MessageSearchChannelDTO
  author: PublicUser
  content: string
  editedAt: string | null
  createdAt: string
}

export type MessageSearchResponse = {
  hits: MessageSearchHitDTO[]
  nextCursor: string | null
}

export type MessageContextResponse = {
  messages: MessageDTO[]
  targetId: string
  targetIndex: number
  hasOlder: boolean
  hasNewer: boolean
}

export type LiveKind = 'call' | 'live'

/**
 * The Live room of one Channel or Direct Message. A 1:1 Direct Message presents
 * it as a `call`; every other conversation as `live`.
 */
export type LiveState = {
  active: boolean
  meetingId: string | null
  participantIds: string[]
  startedBy: string | null
  startedAt: string | null
  kind: LiveKind
  /** A Call the other person has not answered or declined yet. */
  ringing: boolean
}

export type ServerDTO = {
  id: string
  name: string
  iconR2Key: string | null
  ownerId: string
  createdAt: string
  updatedAt: string
}

export type ChannelCategoryDTO = {
  id: string
  name: string
  position: number
  createdAt: string
}

export type ChannelRoleOverrideDTO = {
  channelId: string
  roleId: string
  allow: number
  deny: number
}

export type RightPanelTab = 'members' | 'threads' | 'pins' | 'files' | 'browser'

export type ChannelThreadDTO = {
  id: string
  parentMessageId: string
  title: string
  author: PublicUser
  replyCount: number
  lastReplyAt: string | null
  createdAt: string
}

export type ChannelFileDTO = AttachmentDTO & {
  messageId: string
  uploader: PublicUser
  createdAt: string
}

export type ChannelDTO = {
  personalAgent?: boolean
  id: string
  serverId: string
  name: string
  topic: string
  type: ChannelType
  visibility: ChannelVisibility
  categoryId: string | null
  position: number
  liveMeetingId: string | null
  parentId: string | null
  parentMessageId: string | null
  unread: boolean
  unreadCount?: number
  permissions?: number
  live: LiveState | null
  createdAt: string
  title?: string
  createdBy?: string | null
  dmKind?: 'pair' | 'group'
  dmOwnerId?: string | null
  participants?: PublicUser[]
  frozen?: boolean
  lastAgentMessage?: string | null
  agentWorking?: boolean
  lastMessageAt?: string | null
  /** When the channel, or a Thread's parent channel, was archived: readable, but closed to new activity. */
  archivedAt?: string | null
}

/** An archived Chat channel listed in Server settings for restore. */
export type ArchivedChannelDTO = {
  id: string
  name: string
  topic: string
  visibility: ChannelVisibility
  createdBy: string | null
  archivedAt: string
  archivedBy: { id: string, displayName: string } | null
}

/** A recently active thread shown under its channel in the navigation. */
export type SidebarThreadDTO = {
  id: string
  parentId: string
  title: string
  lastMessageAt: string
  /** Explicitly follows replies; opening a thread only advances its read cursor. */
  following?: boolean
  opened: boolean
  unread: boolean
  unreadCount: number
}

export type RoleDTO = {
  resourceAccess?: import('./resource-access').ResourceAccess
  id: string
  serverId: string
  key: string
  name: string
  permissions: number
  position: number
  isSystem: boolean
  /** Anyone may mention it; otherwise only the Owner and Members with Manage channels can. */
  mentionable?: boolean
  memberCount?: number
  policyCount?: number
}

export type MemberDTO = {
  user: PublicUser
  projectPolicies?: import('./project-access').ProjectPolicyGrant[]
  agentStatus?: AgentDTO['status']
  role: RoleDTO
  nickname: string | null
  status: PresenceStatus
}

export type AuditEntryDTO = {
  id: string
  serverId: string
  actorId: string
  actorName: string
  action: string
  targetType: string
  targetId: string
  meta: Record<string, unknown>
  createdAt: string
}

export type InvitePreviewDTO = {
  code: string
  serverId: string
  serverName: string
  expiresAt: string | null
  uses: number
  maxUses: number
}

export type AiProviderName = 'workers-ai' | 'workers-ai-rest' | 'openai-compatible' | null
export type BrowserProviderName = 'workers' | 'cloudflare-rest' | 'cdp' | null
export type EmailProviderName = 'binding' | 'cloudflare-rest' | 'gateway' | 'smtp' | null
export type EmailInboundProvider = 'binding' | 'bridge' | 'postmark' | 'mailgun' | 'ses' | null
export type CallsProviderName = 'realtimekit' | 'realtimekit-rest' | null

export type RuntimeCapabilities = {
  /** RealtimeKit calls. False when neither Cloudflare's network nor its REST API is available. */
  calls: boolean
  /** An isolated Pi execution provider is configured; tools still require Role grants. */
  containers: boolean
  browser: BrowserProviderName
  emailOutbound: boolean
  /**
   * Inbound mail path. `binding` is Cloudflare Email Routing. The other values
   * are webhooks. `null` means nothing is configured.
   */
  emailInbound: EmailInboundProvider
  /** Which outbound mail path health selected. */
  emailProvider: EmailProviderName
  /** Which calls path health selected. */
  callsProvider: CallsProviderName
}

export type SetupBindings = {
  db: boolean
  r2: boolean
  kv: boolean
  channelDo: boolean
  serverDo: boolean
  rateLimitDo: boolean
  notificationDo: boolean
  agentDo: boolean
  workersAi: boolean
  browser: boolean
}

/** Runtime details of `/api/setup/health`, returned only to signed-in members. */
export type SetupHealthDetails = {
  users: number
  bindings: SetupBindings
  aiProvider: AiProviderName
  aiModel: string | null
  capabilities: RuntimeCapabilities
  realtimekit: boolean
  twitterAuth: boolean
}

/**
 * `GET /api/setup/health`. Anyone may read the public part (the installer's
 * deploy verification and the sign-in/setup pages need it). Before owner setup
 * it also carries `users`, `adminEnv` and `bindings` so the setup page can
 * explain a misconfigured deployment. Members additionally receive
 * {@link SetupHealthDetails}.
 */
export type SetupHealth = {
  version: string
  authMode: AuthMode
  ok: boolean
  ready: boolean
  migrated: boolean
  ownerSetup: boolean
  /** A partner's platform made this Server: people open it signed in from the partner's app, not with a password. */
  partner?: boolean
  partnerLoginName?: string
  adminEnv?: boolean
  appName: string
  iconUrl?: string | null
  faviconVersion?: string | null
  /** Server settings → Appearance; absent before the schema exists. */
  theme?: ServerTheme
  appTitle: string
  appSubtitle: string
} & Partial<SetupHealthDetails>

export type ClientMsg =
  | { t: 'auth'; token: string }
  /** `deliver`: in a Customer Conversation, a reply that leaves through its Source; otherwise a note. */
  | { t: 'desktop.result'; callId: string; result: string }
  | { t: 'message.create'; desktopLanguage?: import('./desktop-agent').DesktopLanguage; content: string; replyToId?: string; clientId: string; attachmentIds?: string[]; browserProfileId?: import('./browser').BrowserProfileId; agentMode?: 'queue' | 'steer'; deliver?: boolean }
  | { t: 'message.update'; id: string; content: string }
  | { t: 'message.delete'; id: string }
  | { t: 'typing'; active: boolean }
  | { t: 'read'; messageId: string; generation?: number }
  | { t: 'reaction.add'; messageId: string; emoji: string }
  | { t: 'reaction.remove'; messageId: string; emoji: string }
  | { t: 'agent.control'; agentId: string; action: 'stop' | 'approve' | 'reject'; executionId?: string }

export type ServerMsg =
  | import('./desktop-agent').DesktopEvent
  | { t: 'hello'; channelId: string; you: PublicUser; live?: LiveState; frozen?: boolean; participants?: PublicUser[]; agentTurns?: AgentTurnDTO[]; agentStreams?: AgentStreamDTO[] }
  | { t: 'message'; message: MessageDTO }
  | { t: 'message.update'; message: MessageDTO; streaming?: boolean }
  | { t: 'thread.created'; messageId: string; threadId: string }
  | { t: 'thread.updated'; threadId: string }
  | { t: 'message.delete'; id: string }
  | { t: 'typing'; userId: string; active: boolean }
  | { t: 'agent.start_failed'; agentId: string; initiatedBy: string; message: string }
  | { t: 'agent.state'; agentId: string; runs: AgentTurnDTO[] }
  /** `at` is the length of the text the delta follows; 0 replaces it, as when a new turn starts. */
  | { t: 'agent.stream'; stream: Omit<AgentStreamDTO, 'text'>; at: number; text: string }
  | { t: 'agent.stream.end'; runId: string }
  | { t: 'presence'; users: Array<{ userId: string; status: PresenceStatus }> }
  | { t: 'live'; live: LiveState }
  | { t: 'dm.participants'; participants: PublicUser[] }
  | { t: 'dm.update'; name: string | null }
  | { t: 'reaction'; messageId: string; emoji: string; userId: string; op: 'add' | 'remove' }
  | { t: 'pin'; messageId: string; pin: MessagePinDTO | null }
  | { t: 'read.ack'; channelId: string; messageId: string; unread: boolean; generation?: number }
  | { t: 'error'; code: string; message: string; clientId?: string }
  | { t: 'ack'; clientId: string; id: string }

export type ServerClientMsg = { t: 'auth'; token: string; visible?: boolean } | { t: 'activity'; visible?: boolean }

export type ServerServerMsg =
  | { t: 'hello'; serverId: string }
  | { t: 'presence'; users: Array<{ userId: string; status: PresenceStatus }> }
  | { t: 'error'; code: string; message: string }
