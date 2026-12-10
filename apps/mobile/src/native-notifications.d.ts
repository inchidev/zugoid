interface Window {
  __ZUGOID_NATIVE_SHOW_SERVERS__?: () => Promise<void>
  __ZUGOID_NATIVE_SWITCH_SERVER__?: () => Promise<void>
  /** Whether this page has room for the app's Server rail right now. */
  __ZUGOID_NATIVE_RAIL__?: (visible: boolean) => Promise<void>
  __ZUGOID_NATIVE_NOTIFICATIONS__?: {
    status: () => Promise<'prompt' | 'subscribed' | 'blocked' | 'error'>
    enable: () => Promise<'prompt' | 'subscribed' | 'blocked' | 'error'>
    disable: () => Promise<void>
    setBadge: (count: number) => Promise<void>
    notify: (notification: { id: string; title: string; body: string; badge: number; url: string }) => Promise<void>
  }
}
