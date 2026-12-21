import { expect, it } from 'vitest'
import { changeWindow, openWindows, simpleCommand } from '../../app/utils/desktop-command'
import { parseCommand } from '../../shared/desktop-command'
import { arrange, limit } from '../../shared/desktop'

const choices = [
  { key: '/projects/board', label: 'Tasks' },
  { key: '/channels', label: 'Chat' },
  { key: 'chat/one', label: 'general' },
  { key: 'task/one', label: 'Review and release' },
]
it('keeps common speech commands local and resolves follow-ups in both languages', () => {
  for (const name of ['Зуг, открой задачи и чат!', 'открой задачи чат.', 'Open Tasks and Chat side by side', 'Открой задачи слева, а чат справа']) {
    expect(simpleCommand(name, choices, -1)).toEqual({ action: 'open', targets: [0, 1] })
  }
  expect(simpleCommand('Открой канал general', choices, -1)).toEqual({ action: 'open', targets: [2] })
  expect(simpleCommand('Open review and release', choices, -1)).toEqual({ action: 'open', targets: [3] })
  expect(simpleCommand('перемести его в лево.', choices, 1)).toEqual({ action: 'move', target: 1, direction: 'left' })
  expect(simpleCommand('сделай его больше', choices, 1)).toEqual({ action: 'grow', target: 1 })
  expect(simpleCommand('move it down', choices, 0)).toEqual({ action: 'move', target: 0, direction: 'down' })
  expect(simpleCommand('покажи все окна', choices, -1)).toEqual({ action: 'fit' })
  expect(simpleCommand('Закрой задачи.', choices, 1)).toEqual({ action: 'close', target: 0 })
  expect(simpleCommand('pan right', choices, 1)).toEqual({ action: 'pan', direction: 'right' })
})

it('never guesses partial, missing, or ambiguous names locally', () => {
  for (const phrase of ['закрой его', 'open payroll', 'open chat and payroll', 'close chat later', 'не закрывай чат']) {
    expect(simpleCommand(phrase, choices, -1)).toBeUndefined()
  }
  expect(simpleCommand('open general', [...choices, { key: 'app/one', label: 'general' }], -1)).toBeUndefined()
})

it('bounds model replies and rejects unrelated actions and paths', () => {
  expect(parseCommand({ action: 'open', targets: [0, 1] }, 2)).toEqual({ action: 'open', targets: [0, 1] })
  expect(parseCommand({ action: 'answer', reply: 'Which one?' }, 2)).toMatchObject({ reply: 'Which one?' })
  for (const bad of [
    { action: 'open', targets: [2] }, { action: 'open', targets: ['0'] }, { action: 'close', target: -1 },
    { action: 'open', targets: [0], url: '/settings' }, { action: 'delete', target: 1 },
    { action: 'answer', reply: 'x'.repeat(401) }, { action: 'move', direction: 'around', target: 0 },
  ]) expect(() => parseCommand(bad, 2)).toThrow()
})

it('adds missing windows atomically without replacing the layout and moves one to a free edge', () => {
  const windows = arrange(['a', 'b']).tiles.map((t, i) => ({ ...t, id: String(i) }))
  const result = openWindows(windows, ['b', 'c', 'b'])!
  expect(result.next[0]).toBe(windows[0])
  expect(result.next[1]!.id).toBe(windows[1]!.id)
  expect(result.next[1]!.x + result.next[1]!.w).toBeLessThan(result.next[2]!.x)
  expect(result.next).toHaveLength(3)
  expect(result.targets).toEqual(['1', result.next[2]!.id])
  const reversed = openWindows(result.next, ['c', 'b'])!
  expect(reversed.next[2]!.x).toBeLessThan(reversed.next[1]!.x)
  expect(reversed.next[0]).toBe(windows[0])
  const moved = changeWindow(result.next[2]!, result.next, { action: 'move', direction: 'left', target: 2 })
  expect(moved.x + moved.w).toBeLessThan(windows[0]!.x)
  expect(changeWindow({ ...moved, w: 2560 }, windows, { action: 'grow', target: 2 }).w).toBe(2560)
  expect(openWindows(Array(limit - 1).fill(windows[0]), ['b', 'c'])).toBeUndefined()
})
