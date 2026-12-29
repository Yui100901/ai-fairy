// 0..1000 is the shared stage timeline. Frame indices stay in the source
// sheet, so a cut beginning on frame 90 never needs to decode frames 0..89.
export interface Cut { first: number; key: number; last: number }
export interface Track { clock: DuetClock; cut: Cut }
type Prepare = (frame: number) => Promise<(() => void) | undefined>

export function frameAt({ first, key, last }: Cut, position: number) {
  const time = Math.max(0, Math.min(1000, position))
  return Math.round(time < 500
    ? first + (key - first) * time / 500
    : key + (last - key) * (time - 500) / 500)
}

// Stages prepare every required actor offscreen, then publish together in
// one browser task. A scrub replaces the target, never queues a stale paint.
// Wait for all decoders even after rejection: each owns a reusable buffer.
export class StageClock {
  private tracks = new Set<Prepare>()
  private position = 0
  private revision = 0
  private running?: Promise<void>

  constructor(private present?: (ms: number) => void) {}

  register(prepare: Prepare) {
    this.tracks.add(prepare)
    this.revision++
    return () => {
      if (this.tracks.delete(prepare)) this.revision++
    }
  }

  seek(position: number) {
    this.position = position
    this.revision++
    this.running ??= Promise.resolve().then(() => this.flush())
    return this.running
  }

  dispose() {
    this.tracks.clear()
    this.present = undefined
    this.revision++
  }

  private async flush() {
    try {
      while (this.tracks.size) {
        const id = this.revision
        const paints = await Promise.allSettled(Array.from(this.tracks, prepare => prepare(this.position)))
        if (id !== this.revision) continue
        for (const paint of paints) if (paint.status === 'rejected') throw paint.reason
        for (const paint of paints) if (paint.status === 'fulfilled') paint.value?.()
        if (id === this.revision) this.present?.(this.position)
        if (id === this.revision) break
      }
    } finally {
      this.running = undefined
    }
  }
}

// Preserve the original two-actor calibration scale and midpoint.
export class DuetClock {
  private stage = new StageClock()
  private position = 0

  register(prepare: Prepare, cut: Cut) {
    const release = this.stage.register(position => prepare(frameAt(cut, position)))
    void this.seek(this.position)
    return release
  }

  seek(position: number) {
    this.position = position
    return this.stage.seek(position)
  }
}
