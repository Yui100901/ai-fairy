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
    const target = Object.assign(new EventTarget(), {
      width: 4, height: 1, dataset: {},
      getBoundingClientRect: () => ({ top: 0, left, width, height: 1 }),
    }) as unknown as HTMLCanvasElement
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
  const spread = readMask({
    clientWidth: 5500, clientHeight: 2,
    querySelectorAll: () => [canvas(5000, 4), canvas(4999, 4), canvas(5001, 4), canvas(6, 4)],
  } as unknown as HTMLElement)
  expect(spread).toEqual([[6, 8, 9, 10, 4999, 5005], []])
})

it('fits a single pet to the current window without changing the selected 50–500% scale', () => {
  const tiny = groupLayout({ ...original, scale: 0.5 })
  expect(tiny).toEqual({ width: 160, height: 118, members: [{ left: 39, top: 0, size: 82 }] })
  const large = { ...original, scale: 5 }
  const full = { width: 880, height: 856, members: [{ left: 30, top: 0, size: 820 }] }
  expect(groupLayout(large)).toEqual(full)
  expect(groupLayout(large, 683, 672)).toEqual({
    width: 683, height: 672, members: [{ left: 23, top: 0, size: 636 }],
  })
  expect(groupLayout(large, 124, 260).members[0]).toEqual({ left: 0, top: 0, size: 124 })
  expect(groupLayout(large, 880, 856)).toEqual(full)
})

it('matches the native grid at both limits and leaves room for the status strip', () => {
  const small = groupLayout({ ...pair, scale: 0.5, group: { mode: 'sync', copies: [0.5] } })
  expect([small.width, small.height]).toEqual([180, 126])
  const mixed = groupLayout({ ...pair, scale: 0.5, group: { mode: 'free', copies: [1, 5] } })
  expect([mixed.width, mixed.height]).toEqual([820, 856])
  expect(mixed.members.map(m => m.size)).toEqual([41, 81, 406])
  for (const { left, top, size } of mixed.members) {
    expect(left + size).toBeLessThanOrEqual(mixed.width)
    expect(top + size).toBeLessThanOrEqual(mixed.height - 36)
  }
})
