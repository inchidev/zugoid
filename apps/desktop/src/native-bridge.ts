import { getCurrentWindow } from '@tauri-apps/api/window'
import { isPermissionGranted, requestPermission, sendNotification } from '@tauri-apps/plugin-notification'
import { openUrl } from '@tauri-apps/plugin-opener'
import { invoke } from '@tauri-apps/api/core'
import { keepRecordingKey } from '../../../packages/native-shell/recording-key'

// Injected by the native shell into each Server's own Client. The Client finds
// window.__ZUGOID_NATIVE_NOTIFICATIONS__ and uses it instead of Web Push.
const titlebarSafeArea = '2.25rem'
// The window controls are centered at 38 points from the leading edge.
const sectionRailWidth = '76px'
const notificationsKey = 'df:native-notifications-enabled'

function notificationId(value: string): number {
  let hash = 0
  for (let index = 0; index < value.length; index++) hash = ((hash * 31) + value.charCodeAt(index)) | 0
  return Math.abs(hash % 2147483647) || 1
}

async function notificationStatus(): Promise<'prompt' | 'subscribed' | 'blocked' | 'error'> {
  try {
    const granted = await isPermissionGranted()
    return granted && localStorage.getItem(notificationsKey) === 'true' ? 'subscribed' : 'prompt'
  }
  catch {
    return 'error'
  }
}

function addTitlebar() {
  const root = document.documentElement
  root.style.setProperty('--df-section-rail-width', sectionRailWidth)
  const titlebar = document.createElement('div')
  titlebar.dataset.tauriDragRegion = ''
  titlebar.setAttribute('aria-hidden', 'true')
  titlebar.style.cssText = `position:fixed;top:0;left:0;width:${sectionRailWidth};height:${titlebarSafeArea};z-index:2147483647`
  const syncRail = () => {
    const separateRail = Boolean(window.__ZUGOID_NATIVE_RAIL_SHOWN__)
    titlebar.hidden = separateRail
    root.style.setProperty('--df-section-rail-top', separateRail ? '0px' : titlebarSafeArea)
  }
  window.addEventListener('zugoid:native-rail', syncRail)
  syncRail()
  document.body.prepend(titlebar)
}

if (location.protocol === 'https:' || location.protocol === 'http:') {
  window.__ZUGOID_NATIVE_SHOW_SERVERS__ = () => invoke('show_server_list')
  window.__ZUGOID_NATIVE_SWITCH_SERVER__ = () => invoke('open_switcher')
  window.__ZUGOID_NATIVE_TOGGLE_RAIL__ = async () => {
    const visible = await invoke<boolean>('toggle_rail')
    window.__ZUGOID_NATIVE_RAIL_SHOWN__ = visible
    return visible
  }
  void invoke<boolean>('rail_visible').then((visible) => {
    window.__ZUGOID_NATIVE_RAIL_SHOWN__ = visible
    window.dispatchEvent(new CustomEvent('zugoid:native-rail', { detail: visible }))
  }).catch(() => undefined)

  window.__ZUGOID_NATIVE_NOTIFICATIONS__ = {
    status: notificationStatus,
    async enable() {
      let granted = await isPermissionGranted()
      if (!granted) granted = await requestPermission() === 'granted'
      if (!granted) return 'blocked'
      localStorage.setItem(notificationsKey, 'true')
      return 'subscribed'
    },
    async disable() {
      localStorage.setItem(notificationsKey, 'false')
      await getCurrentWindow().setBadgeCount().catch(() => undefined)
    },
    async setBadge(count) {
      await getCurrentWindow().setBadgeCount(count > 0 ? count : undefined)
    },
    async notify(notification) {
      if (localStorage.getItem(notificationsKey) !== 'true' || !await isPermissionGranted()) return
      sendNotification({
        id: notificationId(location.origin + notification.id),
        title: notification.title,
        body: notification.body,
        group: location.origin,
      })
    },
  }

  document.addEventListener('DOMContentLoaded', addTitlebar, { once: true })

  // Let Tauri drag from the page headers themselves. Its deep regions stop at
  // buttons, links and other controls, so no overlay has to cover the headers.
  window.addEventListener('mousedown', (event) => {
    if (event.button !== 0 || !(event.target instanceof Element)) return
    event.target.closest('header.df-top-row, header.df-top-row-min')
      ?.setAttribute('data-tauri-drag-region', 'deep')
  }, { capture: true })

  // Desktop shortcuts: Cmd+Shift+K opens Server switcher, Cmd+Alt+S toggles optional left Server rail,
  // Cmd+1..9 jumps directly to the N-th pooled Server.
  window.addEventListener('keydown', (event) => {
    if (!event.metaKey || event.ctrlKey) return
    if (event.shiftKey && !event.altKey && event.key.toLowerCase() === 'k') {
      event.preventDefault()
      void invoke('open_switcher')
      return
    }
    if (event.altKey && !event.shiftKey && event.key.toLowerCase() === 's') {
      event.preventDefault()
      void window.__ZUGOID_NATIVE_TOGGLE_RAIL__?.()
      return
    }
    if (!event.shiftKey && !event.altKey && /^[1-9]$/u.test(event.key)) {
      const target = event.target
      if (target instanceof Element && target.closest('input, textarea, [contenteditable="true"]')) return
      event.preventDefault()
      void invoke('open_server_index', { index: Number(event.key) - 1 })
    }
  })

  document.addEventListener('click', (event) => {
    const element = event.target instanceof Element ? event.target : null
    const anchor = element?.closest('a[href]')
    if (!(anchor instanceof HTMLAnchorElement) || anchor.target !== '_blank') return

    const url = new URL(anchor.href, window.location.href)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return

    event.preventDefault()
    void openUrl(url.href)
  })
}

if (location.protocol === 'https:' || location.protocol === 'http:') {
  // Devices: the Settings page asks the Server for a one-use pairing code, then this Mac redeems it
  // with its own address and writes device.json.
  window.__ZUGOID_NATIVE_DEVICE__ = {
    pair: (input: { server: string; code: string }) => invoke<{ deviceId: string; name: string; platform: string }>('device_pair', { server: input.server, code: input.code }),
  }
}

if (location.protocol === 'https:' || location.protocol === 'http:') {
  // Portal: the page only asks. The app checks that the Portal is on this Server, asks the person in
  // its own dialog and hosts the shared window; false means they said no.
  window.__ZUGOID_NATIVE_PORTAL__ = {
    share: link => invoke<boolean>('portal_share', { link }),
  }
}

if (location.protocol === 'https:' || location.protocol === 'http:') {
  keepRecordingKey({
    serverNeedingKey: async () => {
      const serverId = await invoke<string | null>('server_needing_key')
      return serverId ? { serverId } : null
    },
    saveKey: token => invoke('save_recording_key', { token }),
  }, 'Mac')
}
