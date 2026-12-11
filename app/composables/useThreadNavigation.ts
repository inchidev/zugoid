export function useThreadNavigation() {
  const router = useRouter()
  const ui = useUiStore()

  function parentPath() {
    return router.currentRoute.value.path.split('/threads/')[0]!
  }

  function openThread(id: string, origin: 'channel' | 'threads') {
    return router.push({
      path: `${parentPath()}/threads/${encodeURIComponent(id)}`,
      state: { threadReturn: origin },
    })
  }

  function closeThread(overlay: boolean) {
    const route = router.currentRoute.value
    if (route.params.threadId) {
      const path = parentPath()
      const previous = router.options.history.state.back
      if (router.options.history.state.threadReturn && typeof previous === 'string' && router.resolve(previous).path === path) {
        router.back()
        return
      }
      return router.replace(path)
    }
    ui.threadId = null
    ui.threadParentId = null
    if (overlay && ui.threadReturn === 'channel') ui.mobilePane = 'chat'
  }

  return { openThread, closeThread }
}
