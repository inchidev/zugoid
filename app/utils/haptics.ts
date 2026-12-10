export type HapticStyle = 'selection' | 'light' | 'medium'

/**
 * Triggers subtle tactile feedback on touch devices: native iOS Taptic Engine
 * inside the Zugoid app, with a Web Vibration API fallback where supported.
 */
export function triggerHaptic(style: HapticStyle = 'selection') {
  if (typeof window === 'undefined') return
  if (window.__ZUGOID_NATIVE_HAPTIC__) {
    window.__ZUGOID_NATIVE_HAPTIC__(style)
    return
  }
  if (typeof navigator === 'undefined' || typeof navigator.vibrate !== 'function') return
  const activation = (navigator as Navigator & { userActivation?: { hasBeenActive?: boolean } }).userActivation
  if (activation && !activation.hasBeenActive) return
  try {
    navigator.vibrate(style === 'medium' ? 16 : style === 'light' ? 10 : 6)
  }
  catch {
    // Ignore browsers that block vibration in background/restricted frames.
  }
}
