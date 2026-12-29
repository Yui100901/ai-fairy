import { expect, it } from 'vitest'
import { canvasFrame, setFrame } from '../appearance/frame'
import { defaults } from '../profiles/model'
import { groupLayout } from './groupLayout'
import { readMask } from './hitMap'

const original = defaults().pets[0]!
const pair = { ...original, scale: 0.75, group: { mode: 'sync' as const, copies: [1.5] } }

it('retains natural sizes and matches native window bounds when reflowing a pair', () => {
  expect(groupLayout(original)).toEqual({ width: 176, height: 200, members: [{ left: 6, top: 0, size: 164 }] })
  const wide = groupLayout(pair)
  expect([wide.width, wide.height]).toEqual([508, 290])
  expect(wide.members.map(m => m.size)).toEqual([123, 246])
  const tall = groupLayout(pair, 254, 544)
  expect([tall.width, tall.height]).toEqual([254, 544])
  expect(tall.members.map(m => m.size)).toEqual([123, 246])
  expect(tall.members[1]!.top).toBeGreaterThan(tall.members[0]!.top + 123)
})

it('scales down proportionally only when necessary and keeps the quota area free', () => {
  const layout = groupLayout({ ...pair, group: { mode: 'free', copies: [1.5, 1] } }, 172, 292)
  expect(layout.members).toHaveLength(3)
  expect(layout.members[1]!.size / layout.members[0]!.size).toBeCloseTo(2, 1)
  for (const { left, top, size } of layout.members) {
    expect(left).toBeGreaterThanOrEqual(0)
    expect(top).toBeGreaterThanOrEqual(0)
    expect(left + size).toBeLessThanOrEqual(172)
    expect(top + size).toBeLessThanOrEqual(292 - 36)
  }
})

it('combines and clips transparent spans after scaling without capturing gaps', () => {
  const canvas = (left: number, width: number) => {
    const target = {
      width: 4, height: 1, dataset: {},
      getBoundingClientRect: () => ({ top: 0, left, width, height: 1 }),
    } as unknown as HTMLCanvasElement
    const context = { getImageData: () => ({
      width: 4, height: 1, data: [255, 24, 23, 255].flatMap(a => [0, 0, 0, a]),
    }) } as unknown as CanvasRenderingContext2D
    setFrame(target, canvasFrame(target, context), false)
    return target
  }
  const rows = readMask({
    clientWidth: 12, clientHeight: 2,
    querySelectorAll: () => [canvas(7, 8), canvas(-1, 4), canvas(2, 2)],
  } as unknown as HTMLElement)
  expect(rows).toEqual([[0, 1, 2, 4, 7, 11], []])
})
