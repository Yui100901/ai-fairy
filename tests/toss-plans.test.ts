import { expect, it } from 'vitest'
import { interpolate, stepMs, type Preview } from '../src/play/tossSimulation'
import fixtures from './fixtures/toss-plans.json'

it('draws the 30 native receipts at every knot and contact, with one terminal and no landing at the edge', () => {
  expect(fixtures).toHaveLength(30)
  for (const { plan, side } of fixtures) {
    const p = plan as Preview
    const frames = interpolate(p)
    expect((frames.length - 1) * stepMs).toBe(p.ms)
    for (const [ms, x, y] of p.points) {
      expect(frames[ms / stepMs]).toMatchObject({ x, y })
    }
    expect(frames.flatMap(f => f.wall ? [f.wall] : [])).toEqual(p.walls)
    for (const [ms, phase] of p.stages) {
      const frame = frames[ms / stepMs]!
      expect(frame.edge ?? frame.phase).toBe(phase)
    }
    const landed = frames.filter(f => f.phase?.startsWith('land-'))
    expect(landed).toHaveLength(side === 'bounce' ? 1 : 0)
    if (side !== 'bounce') expect(frames.at(-1)?.edge).toBe(side)
  }
})
