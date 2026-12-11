// @vitest-environment happy-dom
import { mount } from '@vue/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import FloatingNavigation from '../../app/components/layout/FloatingNavigation.vue'

afterEach(() => vi.unstubAllGlobals())

function mountDock() {
  vi.stubGlobal('useShowZugoid', () => false)
  const dock = mount(FloatingNavigation, {
    props: { open: false, side: 'right', height: -1, aboveComposer: true, keyboardHeight: null, canBack: true, canForward: true, canDismiss: true },
    global: { stubs: { Teleport: true, UIcon: true, BrandLogo: true } },
  })
  const button = dock.get('button').element
  button.setPointerCapture = vi.fn()
  vi.spyOn(button, 'getBoundingClientRect').mockReturnValue(new DOMRect(330, 700, 48, 48))
  vi.spyOn(dock.get('.floating-navigation-bounds').element, 'getBoundingClientRect').mockReturnValue(new DOMRect(12, 12, 366, 800))
  function pointer(type: string, clientX: number, clientY: number, timeStamp: number) {
    const event = new PointerEvent(type, { pointerId: 1, isPrimary: true, clientX, clientY, bubbles: true, cancelable: true })
    Object.defineProperty(event, 'timeStamp', { value: timeStamp })
    button.dispatchEvent(event)
  }
  return { dock, pointer }
}

it('docks on the opposite edge without navigating even when a forward swipe is available', () => {
  const { dock, pointer } = mountDock()
  pointer('pointerdown', 350, 724, 0)
  pointer('pointermove', 306, 724, 30)
  pointer('pointermove', 49, 490, 160)
  pointer('pointerup', 49, 490, 180)

  expect(dock.emitted('update:side')).toEqual([['left']])
  expect(dock.emitted('update:height')?.[0]?.[0]).toBeCloseTo(454 / 752)
  expect(dock.emitted('forward')).toBeUndefined()
  dock.unmount()
})

it('keeps quick swipes separate from intentional drags down the same edge', () => {
  const { dock, pointer } = mountDock()
  pointer('pointerdown', 350, 724, 0)
  pointer('pointerup', 305, 724, 55)
  expect(dock.emitted('forward')).toHaveLength(1)
  expect(dock.emitted('update:height')).toBeUndefined()

  pointer('pointerdown', 350, 724, 100)
  pointer('pointermove', 350, 774, 450)
  pointer('pointerup', 350, 774, 470)
  expect(dock.emitted('update:height')?.[0]?.[0]).toBeCloseTo(738 / 752)
  expect(dock.emitted('dismiss')).toBeUndefined()
  dock.unmount()
})
