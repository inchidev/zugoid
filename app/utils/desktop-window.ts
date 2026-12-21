export function isDesktopWindow() {
  if (!import.meta.client || window.parent === window) return false
  try { return window.parent.location.pathname === '/desktop' }
  catch { return false }
}
