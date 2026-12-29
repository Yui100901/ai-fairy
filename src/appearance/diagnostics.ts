// No canvas or event history in the report. Weak keys let retired targets
// disappear even during a measurement. Only live clock ownership survives
// across samples, so a capture starting mid-animation sees the real count.
const clocks = new WeakMap<HTMLCanvasElement, number>()
const resources = ['scenes', 'contexts', 'textures', 'geometries', 'estimatedBytes', 'cachedBytes'] as const
const totals = ['frames', 'pauses', 'releases', 'hiddenFrames'] as const
const nullable = [...resources, 'animations', 'clocks', 'peakClocks', 'firstFrameMs', 'meanIntervalMs', 'maxIntervalMs'] as const
type Resources = Record<typeof resources[number], number | null>
type Sample = Record<typeof totals[number] | 'elapsedMs' | 'fps', number> &
  Record<typeof nullable[number], number | null>
type Snapshot = Resources & { clocks: number | null; animations: number | null }
const snapshots = new WeakMap<HTMLCanvasElement, Snapshot>()
interface Target {
  sample: Sample
  loading?: number
  previous?: number
  intervals: number
  sum: number
}
interface Session {
  started: number
  targets: WeakMap<HTMLCanvasElement, Target>
  rows: Target[]
}
let session: Session | undefined

function target(canvas: HTMLCanvasElement) {
  if (!session) return
  const existing = session.targets.get(canvas)
  if (existing) return existing
  const active = clocks.get(canvas) ?? 0
  const row: Target = {
    sample: {
      frames: 0, hiddenFrames: 0, pauses: 0, releases: 0, elapsedMs: 0, fps: 0,
      firstFrameMs: null, meanIntervalMs: null, maxIntervalMs: null,
      clocks: active, peakClocks: active, animations: active,
      contexts: null, scenes: null, textures: null, geometries: null, estimatedBytes: null, cachedBytes: null,
    },
    intervals: 0, sum: 0,
  }
  const known = snapshots.get(canvas)
  if (known) Object.assign(row.sample, known, { peakClocks: known.clocks })
  session.targets.set(canvas, row)
  session.rows.push(row)
  return row
}

export function startDiagnostics() {
  session = { started: performance.now(), targets: new WeakMap(), rows: [] }
  // A still or paused target may produce no frames during the entire run.
  for (const canvas of document.querySelectorAll<HTMLCanvasElement>('.fairy-stage canvas')) target(canvas)
}

export function finishDiagnostics() {
  const current = session
  session = undefined
  if (!current) return []
  const elapsedMs = performance.now() - current.started
  if (elapsedMs <= 0) return []
  return current.rows.map(({ sample, intervals, sum }) => ({
    ...sample, elapsedMs, fps: sample.frames * 1000 / elapsedMs,
    meanIntervalMs: intervals ? sum / intervals : null,
  }))
}

export function loading(canvas: HTMLCanvasElement) {
  const row = target(canvas)
  if (row) row.loading = performance.now()
}

export function released(canvas: HTMLCanvasElement) {
  snapshots.delete(canvas)
  const row = target(canvas)
  if (!row) return
  row.sample.releases++
  row.loading = undefined
}

export function frameSample(canvas: HTMLCanvasElement, present: boolean) {
  if (!session) return
  const row = target(canvas)!
  const { sample } = row
  if (!present) {
    if (document.hidden && (row.previous !== undefined || canvas.dataset.aspect)) sample.pauses++
    row.previous = undefined
    return
  }
  const now = performance.now()
  sample.frames++
  if (document.hidden) sample.hiddenFrames++
  if (row.loading !== undefined) {
    sample.firstFrameMs ??= now - row.loading
    row.loading = undefined
  }
  if (row.previous !== undefined) {
    const interval = now - row.previous
    row.sum += interval
    row.intervals++
    sample.maxIntervalMs = Math.max(sample.maxIntervalMs ?? 0, interval)
  }
  row.previous = now
}

// An active 2D animation owns exactly one playback clock. Copies own none.
export function animationClock(canvas: HTMLCanvasElement) {
  function change(delta: number) {
    const count = (clocks.get(canvas) ?? 0) + delta
    clocks.set(canvas, count)
    const row = target(canvas)
    if (row) {
      row.sample.clocks = row.sample.animations = count
      row.sample.peakClocks = Math.max(count, row.sample.peakClocks ?? 0)
    }
  }
  let active = true
  change(1)
  return () => {
    if (active) change(-1)
    active = false
  }
}

// Future renderers report live objects after allocation and disposal. Never
// infer driver memory or utilization from geometry/texture counts.
export function resourceSnapshot(canvas: HTMLCanvasElement,
  values: Snapshot) {
  // A still model may not publish any new frames during the capture.
  snapshots.set(canvas, values)
  const row = target(canvas)
  if (!row) return
  for (const key of [...resources, 'clocks', 'animations'] as const) {
    const value = values[key]
    row.sample[key] = value !== null && Number.isSafeInteger(value) && value >= 0 ? value : null
  }
  const current = row.sample.clocks
  row.sample.peakClocks = current === null ? null : Math.max(current, row.sample.peakClocks ?? 0)
}

// Only numeric fields cross into the JSON copied out of the main window.
export function readSamples(data: unknown): Sample[] | undefined {
  if (!Array.isArray(data) || !data.length) return
  const result: Sample[] = []
  for (const item of data) {
    if (!item || typeof item !== 'object') return
    const sample = {} as Sample
    for (const key of [...totals, 'elapsedMs', 'fps', ...nullable] as const) {
      const value = item[key]
      if (!(value === null && (nullable as readonly string[]).includes(key))
        && (!Number.isFinite(value) || value < 0)) return
      sample[key] = value
    }
    if (!sample.elapsedMs) return
    result.push(sample)
  }
  return result
}
