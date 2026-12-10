/** A phone with the Arc Hub & sheet switcher doesn't need the legacy push-aside Server rail. */
export default defineNuxtPlugin(() => {
  const setRail = window.__ZUGOID_NATIVE_RAIL__
  if (!setRail || window.__ZUGOID_NATIVE_SWITCH_SERVER__) return
  const ui = useUiStore()
  const session = useSessionStore()
  watch(() => !session.user || ui.mobilePane === 'sections', (visible) => { void setRail(visible).catch(() => undefined) }, { immediate: true })
})
