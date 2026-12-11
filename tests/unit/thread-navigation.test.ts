import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useThreadNavigation } from '../../app/composables/useThreadNavigation'

const channelPath = '/channels/parent'
const threadPath = `${channelPath}/threads/thread`
const state: { back?: string; threadReturn?: 'channel' | 'threads' } = {}
const current = { path: channelPath, params: {} as Record<string, string> }
const router = {
  currentRoute: { value: current },
  options: { history: { state } },
  push: vi.fn(),
  back: vi.fn(),
  replace: vi.fn(),
  resolve: (path: string) => ({ path: path.split('?')[0] }),
}
const ui = {
  threadId: 'thread' as string | null,
  threadParentId: 'parent' as string | null,
  threadReturn: 'channel',
  mobilePane: 'members',
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubGlobal('useRouter', () => router)
  vi.stubGlobal('useUiStore', () => ui)
  current.path = channelPath
  current.params = {}
  delete state.back
  delete state.threadReturn
  ui.threadId = 'thread'
  ui.threadParentId = 'parent'
  ui.threadReturn = 'channel'
  ui.mobilePane = 'members'
})
afterEach(() => vi.unstubAllGlobals())

it('adds a thread to history with the list it was opened from', () => {
  useThreadNavigation().openThread('thread', 'threads')
  expect(router.push).toHaveBeenCalledWith({ path: threadPath, state: { threadReturn: 'threads' } })
})

it('returns to the previous parent entry so the thread can be reopened with Forward', () => {
  current.path = threadPath
  current.params = { threadId: 'thread' }
  state.back = `${channelPath}?message=original`
  state.threadReturn = 'channel'
  useThreadNavigation().closeThread(true)
  expect(router.back).toHaveBeenCalledOnce()
  expect(router.replace).not.toHaveBeenCalled()
})

it('returns a pasted thread link to its channel rather than exiting that conversation', () => {
  current.path = threadPath
  current.params = { threadId: 'thread' }
  state.back = '/data'
  useThreadNavigation().closeThread(true)
  expect(router.replace).toHaveBeenCalledWith(channelPath)
  expect(router.back).not.toHaveBeenCalled()
})

it('closes a pending thread directly to the conversation', () => {
  ui.threadId = 'pending:original'
  useThreadNavigation().closeThread(true)
  expect(ui.threadId).toBeNull()
  expect(ui.threadParentId).toBeNull()
  expect(ui.mobilePane).toBe('chat')
})
