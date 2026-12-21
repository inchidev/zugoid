// @vitest-environment happy-dom
import { mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import { afterEach, expect, it, vi } from 'vitest'
import DesktopZug from '../../app/components/layout/DesktopZug.vue'

afterEach(() => {
  localStorage.removeItem('zugoid:desktop:zug')
  vi.unstubAllGlobals()
})

it('remembers the edge after a drag without opening chat, then accepts a click', async () => {
  vi.stubGlobal('useShowZugoid', () => true)
  const render = () => mount(DesktopZug, {
    props: { open: false, minimap: true },
    global: { stubs: { BrandLogo: true, UIcon: true } },
  })
  const view = render()
  const button = view.get('button').element
  button.setPointerCapture = vi.fn()
  vi.spyOn(view.element, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 820, 640))
  vi.spyOn(button, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 42, 42))
  function pointer(type: string, clientX: number, clientY: number) {
    button.dispatchEvent(new PointerEvent(type, { pointerId: 1, isPrimary: true, clientX, clientY, bubbles: true }))
  }
  pointer('pointerdown', 21, 21)
  pointer('pointermove', 817, 300)
  pointer('pointerup', 817, 300)
  button.dispatchEvent(new MouseEvent('click', { detail: 1 }))
  await nextTick()
  expect(view.emitted('toggle')).toBeUndefined()
  view.unmount()
  const fresh = render()
  expect(fresh.get('button').element.style.right).toBe('0px')
  await fresh.get('button').trigger('click')
  expect(fresh.emitted('toggle')).toHaveLength(1)
  fresh.unmount()
})
