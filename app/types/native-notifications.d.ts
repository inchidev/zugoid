type ZugoidNativeNotificationStatus = 'prompt' | 'subscribed' | 'blocked' | 'error'

interface Window {
  __ZUGOID_OPEN_AUTH__?: (url: string) => Promise<void>
  __ZUGOID_NATIVE_SHOW_SERVERS__?: () => Promise<void>
  /** Opens the native floating Server switcher (dropdown on macOS, sheet on iOS). */
  __ZUGOID_NATIVE_SWITCH_SERVER__?: () => Promise<void>
  /** Triggers native Taptic Engine feedback on iOS. */
  __ZUGOID_NATIVE_HAPTIC__?: (style?: 'selection' | 'light' | 'medium') => void
  /** Toggles the optional desktop Server rail and returns its new visibility. */
  __ZUGOID_NATIVE_TOGGLE_RAIL__?: () => Promise<boolean>
  /** Whether the optional desktop Server rail is currently visible. */
  __ZUGOID_NATIVE_RAIL_SHOWN__?: boolean
  /** Whether this page has room for the app's Server rail right now. */
  __ZUGOID_NATIVE_RAIL__?: (visible: boolean) => Promise<void>
  /** Share a window of this Mac through a Portal: the app asks the person first. Resolves false when they decline. */
  __ZUGOID_NATIVE_PORTAL__?: {
    share: (link: string) => Promise<boolean>
  }
  /** Pair this Mac as a computer an Agent may use through Server settings → Devices. */
  __ZUGOID_NATIVE_DEVICE__?: {
    pair: (input: { server: string; code: string }) => Promise<{ deviceId: string; name: string; platform: string }>
  }
  __ZUGOID_NATIVE_NOTIFICATIONS__?: {
    status: () => Promise<ZugoidNativeNotificationStatus>
    enable: () => Promise<ZugoidNativeNotificationStatus>
    disable: () => Promise<void>
    setBadge: (count: number) => Promise<void>
    notify: (notification: { id: string; title: string; body: string; badge: number; url: string }) => Promise<void>
  }
}
