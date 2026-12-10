import { serverInitials } from '../../shared/server-initials'
import { lastServerKey, readBookmarks } from './server-list'

// The app's Server rail & floating Server switcher. It runs in its own WebView at the app's own
// address, beside or over the one showing a Server, so a Server's page can reach neither this page
// nor the list it reads.
export type RailHost = {
  open: (origin: string) => void
  showList: () => void
  /** Says the page is up, so the app can tell it which Server is on screen. */
  ready: () => void
  /** Closes a floating dropdown or mobile sheet switcher. */
  close?: () => void
  /** Toggles the optional desktop left Server rail (macOS dropdown mode). */
  toggleRail?: () => void
}

declare global {
  interface Window {
    __ZUGOID_RAIL__?: {
      setActive: (origin: string | null) => void
      setRailVisible?: (visible: boolean) => void
      refresh?: () => void
    }
  }
}

export function mountRail(host: RailHost) {
  const list = document.querySelector<HTMLUListElement>('#servers')!
  const mode = new URLSearchParams(location.search).get('mode') || 'rail'
  if (mode !== 'rail') document.body.dataset.mode = mode
  const expanded = mode === 'dropdown' || mode === 'sheet'
  let active: string | null = null
  let railVisible = false

  function updateRailToggle() {
    const toggle = document.querySelector<HTMLButtonElement>('#toggle-rail')
    if (!toggle) return
    toggle.hidden = !host.toggleRail || mode !== 'dropdown'
    toggle.textContent = railVisible ? 'Hide Server Rail' : 'Show Server Rail'
  }

  function render() {
    list.textContent = ''
    const servers = readBookmarks()
    for (const server of servers) {
      const item = document.createElement('li')
      const button = document.createElement('button')
      button.type = 'button'
      button.className = 'server'
      button.title = server.name
      button.setAttribute('aria-label', server.name)
      if (server.origin === active) button.setAttribute('aria-current', 'page')

      const badge = document.createElement('span')
      badge.className = 'server-badge'
      if (server.iconUrl) {
        const icon = document.createElement('img')
        icon.src = server.iconUrl
        icon.alt = ''
        badge.append(icon)
      }
      else badge.textContent = serverInitials(server.name)

      if (expanded) {
        const meta = document.createElement('span')
        meta.className = 'server-meta'
        const name = document.createElement('strong')
        name.textContent = server.name
        const hostText = document.createElement('small')
        try { hostText.textContent = new URL(server.origin).host }
        catch { hostText.textContent = server.origin }
        meta.append(name, hostText)
        button.append(badge, meta)
        if (server.origin === active) {
          const check = document.createElement('span')
          check.className = 'server-check'
          check.setAttribute('aria-hidden', 'true')
          check.textContent = '✓'
          button.append(check)
        }
      }
      else {
        button.append(badge)
      }

      button.addEventListener('click', () => {
        if (server.origin === active) {
          host.close?.()
          return
        }
        localStorage.setItem(lastServerKey, server.origin)
        host.open(server.origin)
      })
      item.append(button)
      list.append(item)
    }
    const empty = document.querySelector<HTMLElement>('#empty')
    if (empty) empty.hidden = servers.length > 0
    updateRailToggle()
  }

  for (const id of ['list', 'add']) {
    document.querySelector(`#${id}`)?.addEventListener('click', () => host.showList())
  }
  document.querySelector('#toggle-rail')?.addEventListener('click', () => host.toggleRail?.())
  document.querySelector('#backdrop')?.addEventListener('click', () => host.close?.())
  document.querySelector('#close-sheet')?.addEventListener('click', () => host.close?.())
  window.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && expanded) host.close?.()
  })

  window.__ZUGOID_RAIL__ = {
    setActive(origin) { active = origin; render() },
    setRailVisible(visible) { railVisible = visible; updateRailToggle() },
    refresh() { render() },
  }
  window.addEventListener('storage', render)
  render()
  host.ready()
}
