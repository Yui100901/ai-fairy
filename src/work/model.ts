import type { Pose } from '../appearance/actions'

export const labels = { thinking: '思考', busy: '忙碌', waiting: '等待', done: '完成', failed: '失败' }
export type Phase = keyof typeof labels
export type WorkAction = `work-${Phase}`

export const workPoses: Record<WorkAction, { pose: Pose; action: string; message: string }> = {
  'work-thinking': { pose: 'idle', action: 'thinking', message: '正在思考工作任务…' },
  'work-busy': { pose: 'idle', action: 'thinking', message: '工作进行中…' },
  'work-waiting': { pose: 'idle', action: 'idle', message: '等待处理，请到原应用查看' },
  'work-done': { pose: 'happy', action: 'done', message: '工作完成啦！' },
  'work-failed': { pose: 'tired', action: 'tired', message: '工作未完成，请到原应用查看' },
}

type Kind = Phase | 'begin' | 'end'
interface Signal { task: number; at: number; kind: Kind }
const fresh = 60_000
const terminal = (k: Kind) => k === 'end' || k === 'done' || k === 'failed'
const ties = { begin: 0, thinking: 1, busy: 2, waiting: 3, end: 4, done: 5, failed: 6 }
const rank = { waiting: 5, busy: 4, thinking: 3, failed: 2, done: 1 }

function valid(value: unknown): value is Signal {
  if (!value || typeof value !== 'object' || Object.keys(value).length !== 3) return false
  const raw = value as Signal
  return Number.isInteger(raw.task) && raw.task >= 1 && raw.task <= 9999 &&
    Number.isSafeInteger(raw.at) && typeof raw.kind === 'string' && Object.hasOwn(ties, raw.kind)
}

// One board per opt-in and binding generation. Keep terminal records after
// their animation expires, so an older in-flight start cannot resurrect one.
export class WorkBoard {
  private freshResults = new Set<Signal>()
  private tasks = new Map<number, Signal>()
  constructor(private readonly opened: number) {}

  accept(batch: unknown[], now: number) {
    this.prune(now)
    this.freshResults.clear()
    let accepted = false
    const events = batch.slice(0, 64).filter(valid)
    events.sort((a, b) => a.at - b.at || ties[a.kind] - ties[b.kind])
    for (const event of events) {
      if (event.at < this.opened || event.at > now || event.at + fresh <= now) continue
      const last = this.tasks.get(event.task)
      if (last) {
        if (event.at < last.at || (event.at === last.at && ties[event.kind] <= ties[last.kind])) continue
        if (terminal(last.kind) && event.at > last.at && event.kind !== 'begin') continue
      } else if (this.tasks.size >= 64) continue
      this.tasks.set(event.task, event)
      // A same-timestamp correction wins visually. It may replace a result
      // in this batch, but cannot invite again after another poll consumed it.
      const correction = last && event.at === last.at && terminal(last.kind)
      if (terminal(event.kind) && (!correction || this.freshResults.delete(last)))
        this.freshResults.add(event)
      accepted = true
    }
    // The other task may expire on its own timer without a new batch.
    // A masked result must never become an invitation at that point.
    if (this.freshResults.size) {
      const visible = this.current(now).phase
      for (const event of this.freshResults) {
        if (event.kind !== visible) this.freshResults.delete(event)
      }
    }
    return accepted
  }

  // A waiting or busy task can mask an unrelated result. Never invite a
  // companion for that stale result when the higher-priority task clears.
  takeResultAt(phase: Phase, now: number) {
    // Only the original timestamp leaves the private per-task board.
    let latest: number | undefined
    for (const event of this.freshResults) {
      if (event.kind === phase && this.tasks.get(event.task) === event && event.at + 4500 > now)
        latest = Math.max(latest ?? event.at, event.at)
    }
    this.freshResults.clear()
    return latest
  }

  takeResult(phase: Phase, now: number) {
    return this.takeResultAt(phase, now) !== undefined
  }

  private prune(now: number) {
    for (const [id, event] of this.tasks) if (event.at + fresh <= now) this.tasks.delete(id)
  }

  current(now: number) {
    this.prune(now)
    let phase: Phase | undefined
    let expires = Infinity
    for (const { kind, at } of this.tasks.values()) {
      const until = at + (terminal(kind) ? 4500 : fresh)
      if (kind === 'end' || until <= now) continue
      const next = kind === 'begin' ? 'thinking' : kind
      if (!phase || rank[next] > rank[phase]) phase = next
      expires = Math.min(expires, until)
    }
    return { phase, expires }
  }
}
