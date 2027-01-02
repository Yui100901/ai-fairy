// Only the temporary RenderSurface import uses this media query. Do not
// replace window.matchMedia, change OS preferences or use browser flags.
const original = window.matchMedia('(prefers-reduced-motion: reduce)')
const native = original.matches
const simulation = navigator.platform.startsWith('Linux') && import.meta.env.VITE_QA_POSTER_REDUCED === '1'
const test = new class extends EventTarget {
  opened = false
  get matches() { return !this.opened }
}()
export const preference = native || simulation ? test : original
export function motion() {
  return { native, simulation, opened: test.opened, unchanged: native === original.matches }
}
export function allowMotion() {
  if (preference !== test || test.opened || native !== original.matches) return false
  test.opened = true
  test.dispatchEvent(new Event('change'))
  return true
}
