import { expect, it } from 'vitest'
import type { Physics } from '../social/physics'
import cases from './sideImpact.fixture.json'
import { rehearse, stepMs } from './tossSimulation'

it.each(cases)('matches the native $preset sweep for speed $speed', c => {
  for (const side of ['bounce', 'peek', 'stop'] as const) {
    const frames = rehearse(c.preset as Physics, c.speed, c.height, side)
    const hit = frames.find(f => f.wall)?.wall
    expect(hit?.atMs).toBe(c.atMs)
    expect(hit?.right).toBe(c.speed > 0)
    expect(hit?.incoming).toBeCloseTo(c.incoming, 5)
    const last = frames.at(-1)!
    if (side === 'bounce') {
      expect(hit?.outgoing).toBeCloseTo(c.outgoing, 5)
      expect((frames.length - 1) * stepMs).toBe(c.landMs)
      expect(Math.round(last.x)).toBe(c.landX)
      expect(last.y).toBe(0)
      expect(last.phase).toMatch(/^land-/)
    } else {
      expect(hit?.outgoing).toBe(0)
      expect((frames.length - 1) * stepMs).toBe(c.atMs)
      expect(last.edge).toBe(side)
      expect(last.x).toBe(Math.sign(c.speed) * 550)
      expect(Math.round(last.y)).toBe(c.stopHeight)
      expect(frames.some(f => f.phase?.startsWith('land-'))).toBe(false)
    }
  }
})
