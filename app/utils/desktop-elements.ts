import type { DesktopOperation } from '~~/shared/desktop-agent'

const interactive = 'button,a[href],input,textarea,[contenteditable="true"],[role="tab"],[role="button"],[role="menuitem"],[role="option"],[role="checkbox"],[role="switch"]'
const privateArea = '[hidden],[inert],[aria-hidden="true"],[data-private],script,style,iframe,form:has(input[type="password"]),[autocomplete*="password"],[autocomplete="one-time-code"],[autocomplete^="cc-"]'
const sensitive = /password|passcode|secret|api.?key|access.?token|verification.?code|парол|секрет|токен/iu

function label(element: HTMLElement) {
  return (element.getAttribute('aria-label') || element.getAttribute('title') || element.getAttribute('placeholder')
    || (element.matches('input,textarea,[contenteditable]') ? '' : element.innerText) || '').trim().replace(/\s+/gu, ' ').slice(0, 120)
}
function visible(el: HTMLElement) {
  if (!el.isConnected || el.closest(privateArea)) return false
  const bounds = el.getBoundingClientRect()
  const win = el.ownerDocument.defaultView
  return !!win && !!bounds.width && !!bounds.height && bounds.bottom > 0 && bounds.right > 0 && bounds.left < win.innerWidth
    && bounds.top < win.innerHeight && win.getComputedStyle(el).visibility === 'visible'
}
function allowed(el: HTMLElement) {
  if (el.matches('a[href]')) {
    const link = el as HTMLAnchorElement
    if (link.origin !== el.ownerDocument.location.origin || !/^https?:$/u.test(link.protocol)
      || link.hasAttribute('download') || (link.target && link.target !== '_self')) return false
  }
  return visible(el) && !el.matches(':disabled,[aria-disabled="true"],[readonly],input:not([type="text"],[type="search"],[type="checkbox"],[type="radio"],:not([type]))')
    && !sensitive.test([el.id, el.getAttribute('name'), label(el)].join(' '))
}

type Control = Extract<DesktopOperation, { tool: 'control_window' }>
export type DesktopReview = (description: string, signal: AbortSignal) => Promise<boolean>
export type DesktopAccess = 'ask' | 'full'

// Keep live element references in this tab. The Agent never supplies a selector,
// URL, DOM fragment or script. A navigation invalidates all previous grants.
export function desktopElements(review: DesktopReview, access: DesktopAccess = 'ask', point?: (el: HTMLElement) => Promise<void>) {
  let sequence = 0
  const grants = new WeakMap<Document, string>()
  const snapshots = new WeakMap<Document, Map<string, { el: HTMLElement; name: string }>>()

  async function inspect(doc: Document, title: string, signal: AbortSignal, control?: Control) {
    const url = doc.URL
    const check = () => {
      signal.throwIfAborted()
      if (document.hidden || doc.defaultView?.document !== doc || doc.URL !== url || !doc.body) throw new Error('Window changed. Observe again.')
    }
    check()
    if (grants.get(doc) !== url) {
      if (control) throw new Error('Observe the window first.')
      if (access === 'ask' && !await review('Share visible content of “' + title + '” with My agent for this voice session?', signal)) {
        throw new Error('Window not shared. Do not retry without permission.')
      }
      check()
      grants.set(doc, url)
    }
    if (control) {
      const snapshot = snapshots.get(doc)
      snapshots.delete(doc)
      if (control.action === 'scroll') {
        if (!control.direction) throw new Error('Choose a direction.')
        const scrollers = [doc.scrollingElement, ...doc.querySelectorAll<HTMLElement>('main,section,div')].filter(el => {
          if (!el || !visible(el as HTMLElement)) return false
          const style = doc.defaultView!.getComputedStyle(el)
          return (el === doc.scrollingElement || /auto|scroll/u.test(style.overflowY + style.overflowX))
            && (el.scrollHeight > el.clientHeight || el.scrollWidth > el.clientWidth)
        })
        const area = scrollers.sort((a, b) => b!.clientWidth * b!.clientHeight - a!.clientWidth * a!.clientHeight)[0]
        if (!area) throw new Error('No scrollable area.')
        area.scrollBy({ top: control.direction === 'up' ? -320 : control.direction === 'down' ? 320 : 0,
          left: control.direction === 'left' ? -320 : control.direction === 'right' ? 320 : 0 })
      } else {
        const found = snapshot?.get(control.element ?? '')
        if (!found) throw new Error('Observe the window first and use a current ref.')
        const { el, name } = found
        const fill = control.action === 'fill'
        if (fill && (control.text === undefined || !el.matches('input[type="text"],input[type="search"],input:not([type]),textarea,[contenteditable="true"]'))) throw new Error('Choose a text field.')
        if (point) {
          await point(el)
          check()
        }
        const isNavigation = el.matches('[role="tab"]') || (fill && el.matches('input[type="search"]'))
        if (access === 'ask' && !isNavigation && !await review(fill ? 'Fill “' + name + '” in ' + title + ' with “' + control.text + '”?' : 'Click “' + name + '” in ' + title + '?', signal)) {
          throw new Error('Action declined. Do not retry.')
        }
        check()
        if (!allowed(el) || label(el) !== name || el.ownerDocument !== doc) throw new Error('Element changed. Observe again.')
        if (fill) {
          el.focus()
          if (el.isContentEditable) el.textContent = control.text!
          else (el as HTMLInputElement).value = control.text!
          el.dispatchEvent(new Event('input', { bubbles: true }))
        } else el.click()
      }
      return { performed: control.action, window: title }
    }

    const refs = new Map<string, { el: HTMLElement; name: string }>()
    const elements: { ref: string; role: string; name: string }[] = []
    for (const el of doc.querySelectorAll<HTMLElement>(interactive)) {
      if (!allowed(el)) continue
      const name = label(el)
      const role = el.getAttribute('role') || el.localName
      if (!name && !el.matches('input,textarea,[contenteditable="true"]')) continue
      const ref = 'e' + (++sequence)
      refs.set(ref, { el, name })
      elements.push({ ref, role, name })
      if (elements.length === 50) break
    }
    snapshots.set(doc, refs)
    const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT)
    let text = ''
    for (let node = walker.nextNode(); node && text.length < 3200; node = walker.nextNode()) {
      const el = node.parentElement
      if (!el || !node.textContent?.trim() || el.closest('input,textarea,[contenteditable]') || !visible(el)) continue
      text += node.textContent.trim().slice(0, 500) + ' '
    }
    return { title, text, elements }
  }
  return inspect
}
