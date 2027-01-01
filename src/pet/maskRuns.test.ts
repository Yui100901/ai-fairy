// @vitest-environment jsdom
import { invoke } from '@tauri-apps/api/core'
import { expect, it, vi } from 'vitest'
import { desktop } from '../desktop'
import { defaults } from '../profiles/model'
import { soloHost } from '../solo/host'
import { maskRows, publishMask } from './hitMap'
import { packColumns, packRows } from './maskRuns'

vi.mock('@tauri-apps/api/core', async original => ({
  ...await original<typeof import('@tauri-apps/api/core')>(),
  invoke: vi.fn(), isTauri: () => true,
}))

it('budgets every run length as well as every retained endpoint without crossing blank rows', () => {
  const row = Array.from({ length: 16_248 }, (_, i) => i)
  const full = [row, [], row, [], row, [], row, row.slice(), [], []]
  // Four distinct bands of identical spans split by four transparent bands.
  const packed = packRows(full)!
  expect(packed.rows.flat().length + packed.rowCounts.length).toBe(65_000)
  expect(packed.rowCounts).toEqual([1, 1, 1, 1, 1, 1, 2, 2])
  expect(packed.rows.map(r => r.length)).toEqual([16_248, 0, 16_248, 0, 16_248, 0, 16_248, 0])
  expect(packRows([[...row, 16_248, 16_249], ...full.slice(1)])).toBeUndefined()
  expect(packRows([[], ...full])).toBeUndefined()
})

// The #865 repro uses two-pixel stripes, alternating every 28 source rows.
// The two control patches are an opaque square and a transparent hole.
function stripeMask(jagged = false) {
  const pixel = (x: number, y: number) => {
    if (jagged && x >= 4 && x < 24) return x === 6 + y % 16 ? 1 : 0
    if (y >= 140 && y < 180) {
      if (x >= 75 && x < 115) return 1
      if (x >= 205 && x < 245) return 0
    }
    return (Math.floor(x / 2) + Math.floor(y / 28)) % 2 === 0 ? 1 : 0
  }
  const neighbor = (point: number) => Math.max(0, Math.min(327, (point >> 1) + (point % 2 ? 1 : -1)))
  const data = new Uint8ClampedArray(656 * 656 * 4)
  for (let y = 0; y < 656; y++) {
    for (let x = 0; x < 656; x++) {
      // Bilinear 2x sampling places each centre 1/4 texel from the nearest source.
      const u = x >> 1, v = y >> 1, i = neighbor(x), j = neighbor(y)
      const alpha = 9 * pixel(u, v) + 3 * pixel(i, v) + 3 * pixel(u, j) + pixel(i, j)
      data[(y * 656 + x) * 4 + 3] = alpha * 255 / 16
    }
  }
  return maskRows(704, 728, { data, width: 656, height: 656 } as ImageData, { left: 24, top: 0, width: 656, height: 656 })
}

it('retains every physical stripe in bounded desktop and solo payloads', async () => {
  vi.mocked(invoke).mockClear()
  const mask = stripeMask()
  expect(mask.flat()).toHaveLength(100_984)
  const { rows, rowCounts } = packRows(mask)!
  expect(rows.flat()).toHaveLength(2_410)
  expect(rowCounts).toHaveLength(29)
  expect(rows.flatMap((row, i) => Array(rowCounts[i]!).fill(row))).toEqual(mask)
  const failed = vi.fn()
  await publishMask(desktop!, rows, failed, 2, rowCounts)
  await publishMask(soloHost(defaults().pets[0]!), rows, failed, 2, rowCounts)
  const calls = vi.mocked(invoke).mock.calls
  expect(calls.map(([command]) => command)).toEqual(['set_pet_hit_map', 'solo_hit_map'])
  for (const [, args] of calls) {
    expect(args).toEqual({ rows, scale: 2, rowCounts })
    expect(JSON.stringify(args)).toHaveLength(9_507)
  }
  expect(failed).not.toHaveBeenCalled()
})

it('keeps a moving mark beside the stripes without expanding the input to per-pixel arrays', async () => {
  vi.mocked(invoke).mockClear()
  const mask = stripeMask(true)
  expect(mask.flat()).toHaveLength(96_080)
  expect(packRows(mask)).toBeUndefined()
  const { rows, columnHeight } = packColumns(mask, 704)!
  expect(rows.flat()).toHaveLength(5_772)
  expect(rows).toHaveLength(704)
  expect(columnHeight).toBe(728)
  const restored = Array.from({ length: columnHeight }, (): number[] => [])
  for (let y = 0; y < columnHeight; y++) {
    let inside = false
    rows.forEach((spans, x) => {
      const hit = spans.filter(end => end <= y).length % 2 === 1
      if (hit !== inside) restored[y]!.push(x)
      inside = hit
    })
    if (inside) restored[y]!.push(rows.length)
  }
  expect(restored).toEqual(mask)
  const failed = vi.fn()
  await publishMask(desktop!, rows, failed, 2, undefined, columnHeight)
  await publishMask(soloHost(defaults().pets[0]!), rows, failed, 2, undefined, columnHeight)
  const calls = vi.mocked(invoke).mock.calls
  expect(calls.map(([command]) => command)).toEqual(['set_pet_hit_map', 'solo_hit_map'])
  for (const [, args] of calls) {
    expect(args).toEqual({ rows, columnHeight, scale: 2 })
    expect(JSON.stringify(args)).toHaveLength(23_117)
  }
  expect(failed).not.toHaveBeenCalled()
})

it('charges column headers and closes open spans at the far edges within bounded area', () => {
  const rows = Array.from({ length: 1024 }, (_, y): number[] => {
    if (y >= 252) return []
    const spans: number[] = []
    for (let x = (y >> 1) % 2; x < 512; x += 2) {
      if (x || y < 200) spans.push(x, x + 1)
    }
    return spans
  })
  const columns = packColumns(rows, 512)!.rows
  expect(columns.flat().length + columns.length + 1).toBe(64_999)
  rows[200]!.unshift(0, 1)
  expect(packColumns(rows, 512)).toBeUndefined()
  expect(packColumns([[0, 2], [0, 2]], 2)?.rows).toEqual([[0, 2], [0, 2]])
  for (const [w, h] of [[1, 2], [2, 1], [2, 16_386], [16_386, 2], [1024, 1026]] as const) {
    expect(packColumns(Array.from({ length: h }, () => []), w)).toBeUndefined()
  }
})

it('transposes every pair of short rows including common boundaries and touching spans', () => {
  function spans(pattern: number) {
    const edges: number[] = []
    for (let x = 0; x <= 4; x++) {
      if (((pattern ^ (pattern << 1)) >> x) & 1) edges.push(x)
    }
    return edges
  }
  for (let top = 0; top < 16; top++) {
    for (let bottom = 0; bottom < 16; bottom++) {
      const input = [spans(top), spans(bottom)]
      const { rows } = packColumns(input, 4)!
      expect(packColumns(rows, 2)?.rows).toEqual(input)
    }
  }
})
