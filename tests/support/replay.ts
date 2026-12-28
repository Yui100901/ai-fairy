// F04 offline fixtures. Times are absolute milliseconds from the start of a run.
export type Target = Readonly<{
  petId: string
  runtime: string
  account: string
  session: string
  generation: number
}>

export type ProcessSample = {
  petId: string
  pid: number
  role: 'app' | 'helper' | 'updater' | 'managed-cli'
}

export type Step = { at: number } & (
  | { type: 'tick' }
  | { type: 'scan'; processes: readonly ProcessSample[] }
  | { type: 'microphone-permission'; allowed: boolean }
  | { type: 'disconnect' | 'reconnect'; runtime: string }
  | { type: 'send' | 'record'; id: string; target: Target }
  | { type: 'chunk'; id: string; text: string }
  | { type: 'transcript'; id: string; text: string }
  | { type: 'finish'; id: string }
  | { type: 'cancel'; id: string }
)

export type Notice = { at: number } & (
  | { type: 'show' | 'hide'; petId: string }
  | { type: 'send' | 'record' | 'cancel' | 'finish' | 'timeout'; id: string; target: Target }
  | { type: 'permission-denied' | 'disconnect' | 'offline'; id: string; target: Target }
  | { type: 'chunk' | 'draft'; id: string; target: Target; text: string }
)

export class MockClock {
  now = 0
  private timers = new Map<() => void, number>()

  after(delay: number, run: () => void) {
    if (!Number.isSafeInteger(delay) || delay < 0) throw new RangeError('Invalid delay')
    const timer = () => run()
    this.timers.set(timer, this.now + delay)
    return () => this.timers.delete(timer)
  }

  // Deadlines run before a script step at the same instant, in insertion order.
  advanceTo(at: number) {
    if (!Number.isSafeInteger(at) || at < this.now) throw new RangeError('Invalid replay time')
    while (this.timers.size) {
      const [run, due] = [...this.timers].sort((a, b) => a[1] - b[1])[0]!
      if (due > at) break
      this.now = due
      this.timers.delete(run)
      run()
    }
    this.now = at
  }
}

// A scripted source can also feed a real router once its adapter exists.
export function play(steps: readonly Step[], clock: MockClock, dispatch: (step: Step) => void) {
  for (const step of steps) {
    clock.advanceTo(step.at)
    dispatch(step)
  }
}

export function replay(steps: readonly Step[]): Notice[] {
  const clock = new MockClock()
  const log: Notice[] = []
  const visible = new Set<string>()
  const leaving = new Map<string, number>()
  const pending = new Map<string, { target: Target; stop: () => void }>()
  const used = new Set<string>()
  const offline = new Set<string>()
  let permitted = true
  let microphone: { id: string; target: Target } | undefined

  const busy = (petId: string) => [...pending.values()].some(job => job.target.petId === petId)
  function leave(petId: string) {
    if ((leaving.get(petId) ?? Infinity) > clock.now || busy(petId)) return
    visible.delete(petId)
    leaving.delete(petId)
    log.push({ at: clock.now, type: 'hide', petId })
  }

  function scan(samples: readonly ProcessSample[]) {
    const active = new Set(samples.filter(p => p.role === 'app').map(p => p.petId))
    for (const petId of active) {
      leaving.delete(petId)
      if (!visible.has(petId)) log.push({ at: clock.now, type: 'show', petId })
      visible.add(petId)
    }
    for (const petId of visible) {
      if (active.has(petId) || leaving.has(petId)) continue
      leaving.set(petId, clock.now + 15_000)
      clock.after(15_000, () => leave(petId))
    }
  }

  function end(id: string, type: 'finish' | 'cancel' | 'timeout' | 'disconnect') {
    const job = pending.get(id)
    if (!job) return
    job.stop()
    pending.delete(id)
    log.push({ at: clock.now, type, id, target: job.target })
    leave(job.target.petId)
  }

  const arm = (id: string) => clock.after(90_000, () => end(id, 'timeout'))
  play(steps, clock, step => {
    if (step.type === 'tick') return
    if (step.type === 'scan') return scan(step.processes)
    if (step.type === 'microphone-permission') {
      permitted = step.allowed
      if (!permitted && microphone) {
        log.push({ at: step.at, type: 'permission-denied', ...microphone })
        microphone = undefined
      }
      return
    }
    if ('runtime' in step) {
      if (step.type === 'reconnect') {
        offline.delete(step.runtime)
      } else {
        offline.add(step.runtime)
        for (const [id, job] of pending) {
          if (job.target.runtime === step.runtime) end(id, 'disconnect')
        }
      }
      return
    }
    const { id, at, type } = step
    if (type === 'send' || type === 'record') {
      if (used.has(id)) throw new Error('Replay IDs must be unique')
      used.add(id)
      const target = { ...step.target }
      if (type === 'record') {
        if (!permitted) {
          log.push({ at, id, target, type: 'permission-denied' })
          return
        }
        if (microphone) return
        microphone = { id, target }
      } else {
        if (offline.has(target.runtime)) {
          log.push({ at, id, target, type: 'offline' })
          return
        }
        if (busy(target.petId)) return
        pending.set(id, { target, stop: arm(id) })
      }
      log.push({ at, id, type, target })
    } else if (type === 'transcript' || (type === 'cancel' && microphone?.id === id)) {
      if (microphone?.id !== id) return
      const { target } = microphone
      microphone = undefined
      if (type === 'cancel') log.push({ at, id, type, target })
      else log.push({ at, id, type: 'draft', target, text: step.text })
    } else if (type === 'chunk') {
      const job = pending.get(id)
      if (!job) return
      job.stop()
      job.stop = arm(id)
      log.push({ at, id, type, target: job.target, text: step.text })
    } else {
      end(id, type)
    }
  })
  return log
}
