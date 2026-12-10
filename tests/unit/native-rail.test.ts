// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from 'vitest'
import { mountRail } from '../../packages/native-shell/rail'
import { lastServerKey } from '../../packages/native-shell/server-list'

const servers = [
  { origin: 'https://one.example', id: '1', name: 'One' },
  { origin: 'https://two.example', id: '2', name: 'Two', iconUrl: 'https://two.example/icon.png' },
]
const host = () => ({ open: vi.fn(), showList: vi.fn(), ready: vi.fn() })
const buttons = () => [...document.querySelectorAll<HTMLButtonElement>('.server')]

beforeEach(() => {
  localStorage.clear()
  localStorage.setItem('zugoid.native.servers', JSON.stringify(servers))
  document.body.innerHTML = '<button id="list"></button><ul id="servers"></ul><button id="add"></button>'
})

it('shows the device list and says when it is up', () => {
  const app = host()
  mountRail(app)
  expect(buttons().map(button => button.getAttribute('aria-label'))).toEqual(['One', 'Two'])
  expect(buttons()[0]!.textContent).toBe('O')
  expect(buttons()[1]!.querySelector('img')!.getAttribute('src')).toBe('https://two.example/icon.png')
  expect(app.ready).toHaveBeenCalledOnce()
})

it('marks the Server on screen, opens another, and remembers it for the next launch', () => {
  const app = host()
  mountRail(app)
  window.__ZUGOID_RAIL__!.setActive('https://one.example')
  expect(buttons()[0]!.getAttribute('aria-current')).toBe('page')
  buttons()[0]!.click()
  expect(app.open).not.toHaveBeenCalled()
  buttons()[1]!.click()
  expect(app.open).toHaveBeenCalledWith('https://two.example')
  expect(localStorage.getItem(lastServerKey)).toBe('https://two.example')
})

it('leads to the list for all Servers and for adding one', () => {
  const app = host()
  mountRail(app)
  document.querySelector<HTMLButtonElement>('#list')!.click()
  document.querySelector<HTMLButtonElement>('#add')!.click()
  expect(app.showList).toHaveBeenCalledTimes(2)
})

it('renders Server names, active checkmark, Escape close, and rail toggle in dropdown mode', () => {
  history.replaceState(null, '', '/rail.html?mode=dropdown')
  document.body.innerHTML = '<div id="backdrop"></div><div id="sheet-header"><button id="close-sheet"></button></div><button id="list"></button><ul id="servers"></ul><p id="empty" hidden></p><div id="actions"><button id="add"></button><button id="toggle-rail" hidden></button></div>'
  const app = { ...host(), close: vi.fn(), toggleRail: vi.fn() }
  mountRail(app)
  window.__ZUGOID_RAIL__!.setActive('https://two.example')
  window.__ZUGOID_RAIL__!.setRailVisible?.(true)
  expect(document.body.dataset.mode).toBe('dropdown')
  expect(buttons()[1]!.textContent).toContain('Two')
  expect(buttons()[1]!.textContent).toContain('two.example')
  expect(buttons()[1]!.textContent).toContain('✓')
  const toggle = document.querySelector<HTMLButtonElement>('#toggle-rail')!
  expect(toggle.hidden).toBe(false)
  expect(toggle.textContent).toBe('Hide Server Rail')
  toggle.click()
  expect(app.toggleRail).toHaveBeenCalledOnce()
  // Clicking the active Server in dropdown mode closes the switcher cleanly.
  buttons()[1]!.click()
  expect(app.close).toHaveBeenCalledTimes(1)
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
  expect(app.close).toHaveBeenCalledTimes(2)
  history.replaceState(null, '', '/rail.html')
  delete document.body.dataset.mode
})
