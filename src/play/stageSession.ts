import { StageClock } from '../appearance/duetClock'
import { freeModelSlots } from '../appearance/modelPlayer'
import { flightPoint, type Flight, type Point, type StagePlan, type Stop } from './stagePlan'
import { stageTrack, type PoseSample } from './stageTrack'

interface Anchor { slot: number; point: Point }
export interface Presented {
  ms: number
  delayMs: number
  poses: PoseSample[]
  measurements: { slot: number; marker: string; expected: number; submitted: number; source: number }[]
  prop?: { from: Anchor; flight?: Flight; to?: Anchor }
}
interface Box { left: number; top: number; width: number; height: number }

// Resolve normalized image points against live DOM rectangles, including
// CSS scaling, responsive layout and any temporary mirror calibration.
export function propPosition(frame: Presented, stage: Box, actors: Box[], mirror: boolean[]) {
  if (!frame.prop) return
  const project = ({ slot, point }: Anchor) => {
    const box = actors[slot]!
    return {
      x: box.left - stage.left + box.width * (mirror[slot] ? 1 - point.x : point.x),
      y: box.top - stage.top + box.height * point.y,
    }
  }
  const { from, to, flight } = frame.prop
  const start = project(from)
  return flight && to ? flightPoint(flight, frame.ms, start, project(to)) : start
}

function message(error: unknown) {
  // Never display an IPC error (which may contain the user's file paths).
  return error instanceof Error && /^(第 [123] 只|精灵图|模型|当前窗口|三维画布|道具)/.test(error.message)
    ? error.message : '形象加载或定位失败，请检查素材后重新预演。'
}

export function startStage(plan: StagePlan, outputs: HTMLCanvasElement[],
  present: (frame: Presented) => void, failure: (reason: string) => void) {
  const abort = new AbortController()
  const { signal } = abort
  const poses: PoseSample[] = []
  const stops = plan.flights.flatMap(f => [f.from, f.to])
  const endpoints = new Map<Stop, Point>()
  const positions: (Point | undefined)[] = []
  const measurements: Presented['measurements'] = []
  let previous = 0
  let automatic = false
  let ready = false
  let requestedAt = performance.now()
  const expired = () => fail('三秒内未能准备全部首帧，预演已停止。')
  const timeout = window.setTimeout(expired, 3000)
  const clock = new StageClock(ms => {
    if (signal.aborted) return
    if (!ready && performance.now() - requestedAt >= 3000) return expired()
    window.clearTimeout(timeout)
    ready = true
    const delayMs = Math.max(0, performance.now() - requestedAt)
    // Keep recent samples in memory only. A manual jump is not evidence of
    // seeing earlier marks. Playback measures the first frame crossing each.
    if (ms < previous || ms === 0) measurements.length = 0
    for (const stop of stops) {
      if (ms !== stop.atMs && !(automatic && previous < stop.atMs && stop.atMs < ms)) continue
      if (ms === previous && measurements.length) continue
      measurements.push({ slot: stop.slot, marker: stop.marker, expected: stop.atMs,
        submitted: ms + delayMs, source: poses[stop.slot]!.sourceMs })
      if (measurements.length > 6) measurements.shift()
    }
    previous = ms
    const frame: Presented = { ms, poses: poses.slice(), delayMs, measurements: measurements.slice() }
    const flight = plan.flights.find(f => f.from.atMs <= ms && ms < f.to.atMs)
    if (flight) {
      const at = (stop: Stop) => ({ slot: stop.slot, point: endpoints.get(stop)! })
      frame.prop = { from: at(flight.from), to: at(flight.to), flight }
    } else {
      const slot = owner(ms)
      const point = slot === undefined ? undefined : positions[slot]
      if (slot !== undefined && point) frame.prop = { from: { slot, point } }
    }
    present(frame)
  })

  function owner(ms: number) {
    return plan.props.find(p => p.atMs <= ms && ms < p.atMs + p.durationMs)?.slot
  }

  function dispose() {
    if (signal.aborted) return
    window.clearTimeout(timeout)
    clock.dispose()
    abort.abort()
    endpoints.clear()
  }

  function fail(reason: string) {
    if (signal.aborted) return
    dispose()
    failure(reason)
  }

  async function seek(ms: number, playing = false) {
    if (signal.aborted || !ready) return
    automatic = playing
    requestedAt = performance.now()
    try { await clock.seek(ms) } catch (e) { fail(message(e)) }
  }

  async function start() {
    const models = plan.parts.filter(p => p.cues[0]!.media.kind !== 'strip').length
    if (models > freeModelSlots()) throw Error('当前窗口的三维画布不足，请关闭其他预览或更换二维形象。')
    if (outputs.length !== plan.parts.length || outputs.some(canvas => !canvas.getContext('2d'))) {
      throw Error('当前窗口无法绘制全部角色。')
    }
    // Endpoint preparation makes an arbitrary seek into the middle of a
    // transfer independent of which earlier frames were actually displayed.
    await Promise.all(plan.parts.map(async part => {
      const { slot } = part
      const sample = stageTrack(part, outputs[slot]!, signal, fail)
      const anchors = stops.filter(s => s.slot === slot)
      for (const stop of anchors) {
        const pose = await sample(stop.atMs)
        if (signal.aborted) return
        if (stop.cue !== pose.cue) throw Error('道具标记不在当前动作内。')
        endpoints.set(stop, pose.point(stop.marker))
      }
      if (signal.aborted) return
      clock.register(async ms => {
        const pose = await sample(ms)
        if (signal.aborted) return
        const held = owner(ms) === slot
        const local = anchors.filter(s => s.cue === pose.cue && (held || ms === s.atMs))
        let point: Point | undefined
        if (local.length) {
          // An actor may receive and rethrow during a single clip. Follow
          // both live joints when the prop crosses from one hand to another.
          const before = local.filter(s => s.atMs <= ms).at(-1) ?? local[0]!
          const after = local.find(s => s.atMs >= ms) ?? before
          point = pose.point(before.marker)
          if (before !== after) {
            const other = pose.point(after.marker)
            const t = (ms - before.atMs) / (after.atMs - before.atMs)
            point = { x: point.x + (other.x - point.x) * t, y: point.y + (other.y - point.y) * t }
          }
        } else if (held && anchors.length) throw Error('道具缺少当前位置的接点，交接已停止。')
        else if (held) point = { x: .5, y: .5 }
        return () => {
          pose.commit()
          positions[slot] = point
          poses[slot] = pose.sample
        }
      })
    }))
    if (!signal.aborted) await clock.seek(0)
  }
  void start().catch(e => fail(message(e)))
  return { seek, dispose }
}
