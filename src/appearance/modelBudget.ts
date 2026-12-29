import type { Action } from './actions'

export interface Workload {
  size: number
  dpr: number
  action: Action
  lightweight?: boolean
  reduced: boolean
}

export const modelLimit = 2

// One pool per WebView. Only immutable input bytes are shared. The provider
// must check the caller's authorization before admitting each pack to a view.
export function modelPool() {
  const sources = new Map<string, { users: number; bytes: Promise<ArrayBuffer> }>()
  let count = 0
  return {
    get active() { return count },
    get entries() { return sources.size },
    acquire(key: string, read: () => Promise<ArrayBuffer>) {
      if (count >= modelLimit) throw Error('当前窗口的三维画布已满，请关闭其他预览后重试。')
      let source = sources.get(key)
      if (!source) {
        const bytes = read().then(data => {
          if (!(data instanceof ArrayBuffer) || !data.byteLength || data.byteLength > 64 * 1024 * 1024) {
            throw Error('模型数据为空或超过 64 MiB。')
          }
          return data
        })
        source = { users: 0, bytes }
        sources.set(key, source)
      }
      let released = false
      count++
      source.users++
      return {
        bytes: source.bytes,
        release() {
          if (released) return
          released = true
          count--
          if (!--source.users) sources.delete(key)
        },
      }
    },
  }
}

export function modelQuality(work: Workload, pressure: number) {
  const saving = work.lightweight || pressure >= 2
  const busy = pressure >= 1
  const cap = saving ? 320 : busy ? 512 : 768
  const ratio = Math.min(work.dpr, saving ? 1 : busy ? 1.5 : 2)
  const edge = Math.max(1, Math.min(cap, Math.round(work.size * ratio)))
  const idle = work.action === 'idle' || work.action === 'sleep'
  const fps = work.reduced ? 0 : saving ? 8 : busy || idle || edge <= 128 ? 12 : 24
  return { edge, fps, physics: !saving && !work.reduced }
}

// At most one scheduled tick. Static scenes have no animator. Once under
// sustained load a session keeps the cheaper tier until a new player starts.
export function modelClock(draw: (edge: number, delta: number, physics: boolean) => void,
  failure: () => void, keepPlaying: () => boolean = () => true) {
  let timer: number | undefined
  let last: number | undefined
  let pressure = 0
  let slow = 0
  let generation = 0
  let disposed = false
  function stop() {
    generation++
    if (timer !== undefined) window.clearTimeout(timer)
    timer = undefined
    last = undefined
  }
  return {
    refresh(work: Workload, animated: boolean) {
      if (disposed) return
      stop()
      const token = generation
      function paint() {
        if (token !== generation || disposed) return
        timer = undefined
        const start = performance.now()
        const { edge, fps, physics } = modelQuality(work, pressure)
        // A suspended machine must not fast-forward animation or physics.
        const delta = last === undefined ? 0 : Math.min(100, start - last) / 1000
        last = start
        try { draw(edge, delta, physics) } catch {
          if (token === generation) { stop(); failure() }
          return
        }
        if (!animated || !fps || generation !== token || !keepPlaying()) return
        const cost = performance.now() - start
        const interval = 1000 / fps
        slow = cost > interval * 0.75 ? slow + 1 : 0
        if (slow >= 4) {
          pressure = Math.min(2, pressure + 1)
          slow = 0
        }
        timer = window.setTimeout(paint, Math.max(4, Math.ceil(interval - cost)))
      }
      paint()
    },
    dispose() { disposed = true; stop() },
  }
}
