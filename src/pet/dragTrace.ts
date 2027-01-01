import type { Desktop } from '../desktop'

type Mark = 'drag' | 'grip' | 'x11' | 'confirm' | 'lock' | 'unlock' | 'edge-restore'
  | 'lock-ok' | 'lock-error' | 'drag-ok' | 'drag-error' | 'confirm-yes' | 'confirm-no' | 'confirm-unknown'
type Kind = Mark | 'pointerdown' | 'pointerup' | 'pointercancel' | 'capture' | 'lost'
  | 'down' | 'up' | 'click' | 'contextmenu' | 'move' | 'focus' | 'blur' | 'move-unavailable'
type Trace = {
  schema: 1
  source: 'pet'
  run: string
  startedAt: number
  dropped: number
  events: { seq: number; ms: number; kind: Kind }[]
}

declare global {
  interface Window {
    fairyDragTrace?: { start(run: string): Promise<void>; finish(): string }
  }
}

// One pet WebView, one explicit run. Never retain events, coordinates or
// native payloads. Bind a gesture to this recording so late replies cannot
// appear in the next trial. A resolved drag request alone is not movement.
let record: ((kind: Mark) => void) | undefined

function observe(signal: AbortSignal, add: (kind: Kind) => void) {
  const options = { signal, capture: true, passive: true }
  let left: number | undefined
  let captured: number | undefined
  const pointer = (kind: 'pointerdown' | 'pointerup' | 'pointercancel' | 'capture' | 'lost') =>
    (e: PointerEvent) => {
      if (e.pointerType !== 'mouse' || !e.isPrimary) return
      // Capture can transfer while pressed. Its final loss may also follow up or cancel.
      if (kind === 'pointerdown') {
        captured = undefined
        left = e.button === 0 ? e.pointerId : undefined
        if (left === undefined) return
      } else if (kind === 'pointerup') {
        if (e.button !== 0) return
        if (e.pointerId === left) left = undefined // Also record isolated left releases.
      } else if (kind === 'lost') {
        if (e.pointerId !== captured) return
        captured = undefined
      } else {
        if (e.pointerId !== left) return
        if (kind === 'capture') captured = left
        else left = undefined // pointercancel
      }
      add(kind)
    }
  window.addEventListener('pointerdown', pointer('pointerdown'), options)
  window.addEventListener('pointerup', pointer('pointerup'), options)
  window.addEventListener('pointercancel', pointer('pointercancel'), options)
  window.addEventListener('gotpointercapture', pointer('capture'), options)
  window.addEventListener('lostpointercapture', pointer('lost'), options)
  window.addEventListener('mousedown', e => { if (e.button === 0) add('down') }, options)
  window.addEventListener('mouseup', e => { if (e.button === 0) add('up') }, options)
  window.addEventListener('click', e => {
    if (e.button === 0 && e.detail > 0 && (!('pointerType' in e) || e.pointerType === 'mouse')) add('click')
  }, options)
  window.addEventListener('contextmenu', () => add('contextmenu'), options)
  for (const kind of ['focus', 'blur'] as const) {
    window.addEventListener(kind, e => { if (e.target === e.currentTarget) add(kind) }, options)
  }
}

function attach(host: Pick<Desktop, 'watchMove'>) {
  let current: { trace: Trace; listeners: AbortController } | undefined
  function stop() {
    record = undefined
    current?.listeners.abort()
    current = undefined
  }
  const api = {
    async start(run: string) {
      if (current || window.fairyDragTrace !== api) throw Error('请先结束当前记录，或在当前精灵窗口重新开始。')
      if (typeof run !== 'string' || !/^[A-Za-z0-9_-]{1,48}$/.test(run)) throw Error('测试编号无效。')
      const trace: Trace = { schema: 1, source: 'pet', run, startedAt: Date.now(), dropped: 0, events: [] }
      const start = performance.now()
      const listeners = new AbortController()
      const { signal } = listeners
      current = { trace, listeners }
      function add(kind: Kind) {
        if (signal.aborted) return
        if (trace.events.length >= 2048) { trace.dropped++; return }
        trace.events.push({ seq: trace.events.length + 1, ms: Math.floor(performance.now() - start), kind })
      }
      record = add
      observe(signal, add)
      if (!host.watchMove) return add('move-unavailable')
      try {
        const off = await host.watchMove(() => add('move'))
        async function release() {
          try { await off() } catch { /* The native window may already be gone. */ }
        }
        if (signal.aborted) await release()
        else signal.addEventListener('abort', release, { once: true })
      } catch { add('move-unavailable') }
    },
    finish() {
      if (!current) throw Error('没有正在进行的记录。')
      const { trace } = current
      stop()
      return JSON.stringify(trace)
    },
  }
  window.fairyDragTrace = api
  return () => {
    stop()
    if (window.fairyDragTrace === api) delete window.fairyDragTrace
  }
}

export const dragTrace = import.meta.env.DEV && import.meta.env.VITE_FAIRY_DRAG_TRACE === '1'
  ? { attach, current: () => record, mark: (kind: Mark) => record?.(kind) } : undefined
