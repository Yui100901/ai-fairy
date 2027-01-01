// @vitest-environment jsdom
import { invoke } from '@tauri-apps/api/core'
import { expect, it, vi } from 'vitest'
import { desktop } from '../desktop'
import { defaults } from '../profiles/model'
import { soloHost } from '../solo/host'
import { maskRows, publishMask } from './hitMap'
import { packRows } from './maskRuns'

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
function stripeMask() {
  const pixel = (x: number, y: number) => {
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
