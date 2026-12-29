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

// All registered strip players prepare offscreen. Only commit their frames
// after the slowest participant is ready, in the same browser task. Coalesce
// manual seeks while a decoder is busy; disposal invalidates stale paints.
export class DuetClock {
  private tracks = new Map<Prepare, Cut>()
  private position = 0
  private revision = 0
  private running?: Promise<void>

  register(prepare: Prepare, cut: Cut) {
    this.tracks.set(prepare, cut)
    void this.seek(this.position)
    return () => {
      this.tracks.delete(prepare)
      this.revision++
    }
  }

  seek(position: number) {
    this.position = position
    this.revision++
    this.running ??= Promise.resolve().then(() => this.flush())
    return this.running
  }

  private async flush() {
    try {
      while (this.tracks.size) {
        const id = this.revision
        const paints = await Promise.all(Array.from(this.tracks, ([prepare, cut]) =>
          prepare(frameAt(cut, this.position))))
        if (id !== this.revision) continue
        for (const draw of paints) draw?.()
        if (id === this.revision) break
      }
    } finally {
      this.running = undefined
    }
  }
}
