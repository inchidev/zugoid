import { useQueryClient } from '@tanstack/vue-query'
import type { SavedTarget } from '~~/shared/saved-items'

export function useSavedItems() {
  const { api } = useApi()
  const qc = useQueryClient()
  const toast = useToast()
  async function change(target: SavedTarget, remove = false) {
    await api('/api/saved', { method: remove ? 'DELETE' : 'POST', body: target })
    await qc.invalidateQueries({ queryKey: ['saved-items'] })
    if (target.kind === 'item') await qc.invalidateQueries({ queryKey: ['data-resources'] })
  }
  async function saveForLater(target: SavedTarget) {
    try {
      await change(target)
      toast.add({ title: 'Added to Saved', color: 'success', actions: [{ label: 'Open Saved', to: '/saved' }] })
    }
    catch (error) { toast.add({ title: errorMessage(error), color: 'error' }) }
  }
  return { change, saveForLater }
}
