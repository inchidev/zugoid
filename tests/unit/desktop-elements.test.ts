// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { desktopElements, type DesktopAccess } from '../../app/utils/desktop-elements'

afterEach(() => {
  document.body.replaceChildren()
  vi.restoreAllMocks()
})
function setup(access?: DesktopAccess) {
  document.body.innerHTML = `<main>
    <button role="tab">Board</button><button role="tab">List</button>
    <button>Send</button><input placeholder="Comment"><input type="password" placeholder="Account">
    <div data-private><span>secret</span><button>Private</button></div><p hidden>hidden</p>
    <a href="https://external.example/">External</a><a href="/export" download>Download</a>
    <input type="file"><p>Visible tasks</p>
  </main>`
  for (const node of document.body.querySelectorAll<HTMLElement>('*')) node.style.visibility = 'visible'
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 10, 100, 30))
  const review = vi.fn(async () => true)
  const inspect = desktopElements(review, access)
  const controller = new AbortController()
  const call = (control?: Parameters<typeof inspect>[3]) => inspect(document, 'Tasks', controller.signal, control)
  return { review, call, controller }
}
it('asks before reading, filters private areas and uses only the latest element refs', async () => {
  const { review, call } = setup()
  review.mockResolvedValueOnce(false)
  await expect(call()).rejects.toThrow('not shared')
  const view = await call()
  if (!view.elements) throw new Error('No elements')
  expect(view.elements.map(e => e.name)).toEqual(['Board', 'List', 'Send', 'Comment'])
  expect(view.text).toContain('Visible tasks')
  expect(view.text).not.toContain('secret')
  expect(view.text).not.toContain('hidden')
  const click = vi.fn()
  document.querySelectorAll('button')[1]!.addEventListener('click', click)
  const action = { tool: 'control_window', window: 'Tasks', action: 'click', element: view.elements[1]!.ref } as const
  await call(action)
  expect(click).toHaveBeenCalledOnce()
  expect(review).toHaveBeenCalledTimes(2)
  await expect(call(action)).rejects.toThrow('Observe')
  await call()
  await expect(call(action)).rejects.toThrow('Observe')
})

it('Full access reads, fills and clicks without prompts while preserving scope and current refs', async () => {
  const { review, call, controller } = setup('full')
  const view = await call()
  expect(view.elements?.map(e => e.name)).toEqual(['Board', 'List', 'Send', 'Comment'])
  expect(view.text).not.toContain('secret')
  const fill = { tool: 'control_window', window: 'Tasks', action: 'fill', element: view.elements![3]!.ref, text: 'Hello' } as const
  await call(fill)
  expect(document.querySelector('input')!.value).toBe('Hello')
  await expect(call(fill)).rejects.toThrow('Observe')
  const next = await call()
  const button = document.querySelectorAll('button')[2]!
  const clicked = vi.fn()
  button.addEventListener('click', clicked)
  await call({ tool: 'control_window', window: 'Tasks', action: 'click', element: next.elements![2]!.ref })
  expect(clicked).toHaveBeenCalledOnce()
  const last = await call()
  button.setAttribute('data-private', '')
  await expect(call({ tool: 'control_window', window: 'Tasks', action: 'click', element: last.elements![2]!.ref })).rejects.toThrow('changed')
  expect(clicked).toHaveBeenCalledOnce()
  controller.abort()
  await expect(call()).rejects.toThrow()
  expect(review).not.toHaveBeenCalled()
})

it('checks the actual action, cancellation and changes to the element after review', async () => {
  const { review, call, controller } = setup()
  const view = await call()
  const click = vi.fn()
  const send = document.querySelectorAll('button')[2]!
  send.addEventListener('click', click)
  const action = { tool: 'control_window', window: 'Tasks', action: 'click', element: view.elements![2]!.ref } as const
  review.mockResolvedValueOnce(false)
  await expect(call(action)).rejects.toThrow('declined')
  const next = await call()
  review.mockImplementationOnce(async () => { send.innerText = 'Delete'; return true })
  await expect(call({ ...action, element: next.elements![2]!.ref })).rejects.toThrow('changed')
  expect(click).not.toHaveBeenCalled()
  controller.abort()
  await expect(call()).rejects.toThrow()
})

it('fills a reviewed text field with plain text and dispatches input', async () => {
  const { call, review } = setup()
  const view = await call()
  const input = document.querySelector('input')!
  const edit = vi.fn()
  input.addEventListener('input', edit)
  await call({ tool: 'control_window', window: 'Tasks', action: 'fill', element: view.elements![3]!.ref, text: '<hello>' })
  expect(input.value).toBe('<hello>')
  expect(edit).toHaveBeenCalledOnce()
  expect(review).toHaveBeenCalledTimes(2)
})
