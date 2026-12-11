import { reactive } from 'vue'
import type { CanvasNodeDTO } from '../../shared/types'

const editableKeys = ['content', 'x', 'y', 'width', 'height', 'color', 'meta'] as const
export type CanvasNodePatch = Partial<Pick<CanvasNodeDTO, typeof editableKeys[number]>>

function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (typeof a === 'object' && typeof b === 'object' && a !== null && b !== null) {
    return JSON.stringify(a) === JSON.stringify(b)
  }
  return false
}

/** Keep one draft and one serialized writer for each item, even across canvas navigation. */
export function createCanvasNodeEditor(initial: CanvasNodeDTO, write: (patch: CanvasNodePatch, version: number) => Promise<CanvasNodeDTO>) {
  const state = reactive({ node: { ...initial, meta: { ...initial.meta } }, saving: false, error: '' })
  let saved: CanvasNodeDTO = { ...initial, meta: { ...initial.meta } }
  let pending: Promise<void> | undefined

  function changes(): CanvasNodePatch {
    const diff: Record<string, unknown> = {}
    for (const key of editableKeys) {
      if (!sameValue(state.node[key], saved[key])) diff[key] = state.node[key]
    }
    return diff as CanvasNodePatch
  }

  function receive(incoming: CanvasNodeDTO) {
    if (state.saving || incoming.version < saved.version) return
    const dirty = changes()
    const conflicted = editableKeys.some(key => key in dirty && !sameValue(incoming[key], saved[key]) && !sameValue(incoming[key], state.node[key]))
    Object.assign(state.node, incoming, dirty)
    saved = { ...incoming, meta: { ...incoming.meta } }
    if (conflicted) state.error = 'This item changed elsewhere. Your edits are kept here.'
  }

  function save(retry = false): Promise<void> {
    if (pending) return pending
    if (state.error && !retry) return Promise.resolve()
    state.error = ''
    state.saving = true
    pending = (async () => {
      try {
        while (Object.keys(changes()).length) {
          const sent = { ...state.node, meta: { ...state.node.meta } }
          const result = await write(changes(), saved.version)
          const newer: Record<string, unknown> = {}
          for (const key of editableKeys) {
            if (!sameValue(state.node[key], sent[key])) newer[key] = state.node[key]
          }
          Object.assign(state.node, result, newer)
          saved = { ...result, meta: { ...result.meta } }
        }
      }
      catch (error) {
        state.error = error instanceof Error ? error.message : 'Could not save this item.'
      }
      finally {
        state.saving = false
      }
    })().finally(() => { pending = undefined })
    return pending
  }

  function discard(incoming: CanvasNodeDTO) {
    Object.assign(state.node, incoming, { meta: { ...incoming.meta } })
    saved = { ...incoming, meta: { ...incoming.meta } }
    state.error = ''
  }

  return { state, receive, save, discard, isDirty: () => Object.keys(changes()).length > 0 }
}
