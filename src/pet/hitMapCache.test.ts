// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { contentBounds } from '../appearance/atomic'
import { getFrame, invalidateFrame, paintGeneration, pointAlpha, setFrame, type RenderFrame } from '../appearance/frame'
import type { Desktop } from '../desktop'
import { maskRows, publishMask, readMask, silhouette, useHitMap } from './hitMap'

afterEach(() => { vi.unstubAllGlobals(); document.body.replaceChildren() })

function stage(size: number, count: number, scale = 1) {
  const root = document.createElement('div')
  document.body.append(root)
  const edge = Math.round(size * scale)
  Object.defineProperties(root, {
    clientWidth: { value: size * count }, clientHeight: { value: size },
  })
  const width = edge, height = edge
  const data = new Uint8ClampedArray(width * height * 4).fill(255)
  const mask = vi.fn(() => ({ width, height, data }))
  const alphaAt = vi.fn((u, v) => data[4 * (Math.floor(v * height) * width + Math.floor(u * width)) + 3]!)
  const frame: RenderFrame = { aspect: 1, rect: { x: 0, y: 0, width: 1, height: 1 }, regions: [], mask, alphaAt, copyTo() {} }
  const parts = Array.from({ length: count }, (_, i) => {
    const canvas = document.createElement('canvas')
    root.append(canvas)
    canvas.width = canvas.height = edge
    const box = new DOMRect(i * size, 0, size, size)
    canvas.getBoundingClientRect = () => box
    setFrame(canvas, frame, false, !!i)
    return { canvas, box }
  })
  return { root, parts, frame, mask, alphaAt, data, edge }
}

it('keeps each flat copy only at its sampled position without reviving the source or rereading pixels', () => {
  const { root, frame, mask, parts } = stage(8, 3)
  frame.flat = {}
  parts.forEach(({ canvas }, i) => setFrame(canvas, frame, true, i > 0))
  const first = readMask(root)
  expect(first[0]).toEqual([0, 24])
  parts.forEach(({ canvas }, i) => invalidateFrame(canvas, true, i > 0))
  expect(parts.every(({ canvas }) => getFrame(canvas) === null)).toBe(true)
  expect(paintGeneration(frame)).toBeUndefined()
  expect(readMask(root)).toBe(first)
  parts[1]!.box.x = 5
  expect(readMask(root)[0]).toEqual([0, 8, 16, 24])
  parts[1]!.box.x = 8
  invalidateFrame(parts[0]!.canvas, false)
  expect(readMask(root)[0]).toEqual([16, 24])
  invalidateFrame(parts[2]!.canvas, false, true)
  expect(readMask(root)[0]).toEqual([])
  expect(mask).toHaveBeenCalledOnce()
})

it('shares one source generation for a full group and only reprojects the moved member', () => {
  const { root, frame, mask, parts, alphaAt } = stage(128, 3)
  const meter = { hits: 0, projections: 0, scanned: 0 }
  const generation = paintGeneration(frame)
  expect(pointAlpha(frame, .25, .25)).toBe(255)
  expect(mask).not.toHaveBeenCalled()
  const first = readMask(root, meter)
  for (let i = 1; i < 10; i++) expect(readMask(root, meter)).toBe(first)
  expect(first.every(row => row.length === 2 && row[0] === 0 && row[1] === 384)).toBe(true)
  expect(meter).toEqual({ hits: 27, projections: 3, scanned: 49152 })
  parts[1]!.box.x = 129
  expect(readMask(root, meter)[0]).toEqual([0, 128, 129, 384])
  expect(first[0]).toEqual([0, 384])
  expect(meter.projections).toBe(4)
  expect(paintGeneration(frame)).toBe(generation)
  expect(contentBounds(frame)).toEqual(frame.rect)
  expect(pointAlpha(frame, .25, .25)).toBe(255)
  expect(alphaAt).toHaveBeenCalledOnce()
  expect(mask).toHaveBeenCalledOnce()
  parts[2]!.canvas.remove()
  expect(readMask(root)[0]).toEqual([0, 128, 129, 257])
})

it.each([192, 384, 512].flatMap(size => [1, 1.5, 2].map(scale => [size, scale] as const)))(
  'matches full projection after redraw, mirror, clip and retirement at %i / %s', (size, scale) => {
    vi.stubGlobal('devicePixelRatio', scale)
    const { root, parts, data, edge, frame, mask } = stage(size, 1, scale)
    const { canvas, box } = parts[0]!
    const gen = paintGeneration(frame)
    readMask(root)
    for (let y = 0; y < edge; y++) {
      for (let x = 0; x < edge; x++) data[4 * (y * edge + x) + 3] = [24, 0, 23, 255][Math.floor(4 * x / edge)]!
    }
    setFrame(canvas, frame, false)
    expect(paintGeneration(frame)).not.toBe(gen)
    expect(pointAlpha(frame, .3, .5)).toBe(0)
    expect(pointAlpha(frame, .5, .5)).toBe(23)
    const image = { width: edge, height: edge, data } as ImageData
    expect(readMask(root)).toEqual(maskRows(size, size, image, box))
    box.x = -3.25
    box.y = .51
    box.width = size - .33
    expect(readMask(root)).toEqual(maskRows(size, size, image, box))
    frame.rect.width = .3
    const unflipped = readMask(root)[2]!
    expect(unflipped[0]).toBe(0)
    canvas.style.transform = 'scaleX(-1)'
    expect(readMask(root)[2]![0]).toBeGreaterThan(size / 2)
    expect(mask).toHaveBeenCalledTimes(2)
    setFrame(canvas, null)
    expect(readMask(root)).toEqual(Array.from({ length: size }, () => []))
  })

it('does not allow a slow failed write or queued old rows to shadow the final clear', async () => {
  let reject!: () => void
  const setMask = vi.fn().mockImplementationOnce(() => new Promise<void>((_, fail) => { reject = fail }))
    .mockResolvedValue(undefined)
  const host = { setMask } as unknown as Desktop
  const fail = vi.fn()
  const pending = publishMask(host, [[0, 3]], fail)
  await publishMask(host, [[]], fail)
  await publishMask(host, [], fail)
  reject()
  await pending
  expect(setMask.mock.calls).toEqual([[[[0, 3]]], [[]]])
  expect(fail).not.toHaveBeenCalled()
})

it('keeps opaque and transparent X11 pixels distinct within each doubled CSS cell', () => {
  const { root, data, mask, parts } = stage(2, 2, 2)
  data.fill(0)
  data[3] = 255
  data[7] = 23
  data[11] = 24
  data[4 * 5 + 3] = 23
  const meter = { hits: 0, projections: 0, scanned: 0 }
  const logical = readMask(root)
  expect(logical).toEqual([[], []])
  const physical = readMask(root, meter, 2)
  expect(physical).toEqual([[0, 1, 2, 3, 4, 5, 6, 7], [], [], []])
  expect(readMask(root, meter, 2)).toBe(physical)
  expect(meter).toEqual({ hits: 2, projections: 2, scanned: 32 })
  parts[1]!.box.x = 1.5
  expect(readMask(root, meter, 2)[0]).toEqual([0, 1, 2, 4, 5, 6])
  expect(meter.projections).toBe(3)
  parts[1]!.box.x = 2
  expect(readMask(root)).toEqual(logical)
  expect(mask).toHaveBeenCalledOnce()
})

it('delivers alternating thin stripes as one repeated physical row without shrinking the CSS silhouette', async () => {
  vi.useFakeTimers()
  vi.stubGlobal('devicePixelRatio', 2)
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  const { root, data, mask, parts, frame } = stage(128, 1, 2)
  // 65,536 endpoints. A CSS-centre fallback loses every visible column.
  for (let i = 7; i < data.length; i += 8) data[i] = 0
  const setMask = vi.fn(async (..._args: Parameters<NonNullable<Desktop['setMask']>>) => {})
  const host = { setMask } as unknown as Desktop
  const failed = vi.fn()
  const ref = { current: root }
  const hook = renderHook(() => useHitMap(host, ref, 'stripes', false, failed, 2))
  const repaint = () => act(async () => { await vi.advanceTimersByTimeAsync(48) })
  try {
    await repaint()
    const edge = Array.from({ length: 256 }, (_, i) => i)
    expect(setMask.mock.calls.at(-1)).toEqual([[edge], 2, [256]])
    expect(silhouette(root)).toEqual(Array.from({ length: 128 }, () => [0, 128]))
    window.dispatchEvent(new Event('resize'))
    await repaint()
    expect(setMask).toHaveBeenCalledOnce()
    expect(mask).toHaveBeenCalledOnce()
    // Identical retained rows with different counts must still refresh input.
    for (const blank of [1, 2]) {
      data.fill(0, 0, blank * 256 * 4)
      setFrame(parts[0]!.canvas, frame, false)
      window.dispatchEvent(new Event('resize'))
      await repaint()
      expect(setMask.mock.calls.at(-1)).toEqual([[[], edge], 2, [blank, 256 - blank]])
      expect(silhouette(root)?.[0]).toEqual(blank === 1 ? [0, 128] : [])
    }
    vi.stubGlobal('devicePixelRatio', 1)
    window.dispatchEvent(new Event('resize'))
    await repaint()
    expect(setMask.mock.calls.at(-1)).toEqual([Array.from({ length: 128 }, () => [])])
    vi.stubGlobal('devicePixelRatio', 2)
    window.dispatchEvent(new Event('resize'))
    await repaint()
    expect(setMask.mock.calls.at(-1)).toEqual([[[], edge], 2, [2, 254]])
    expect(mask).toHaveBeenCalledTimes(3)
    data.fill(0)
    data[3] = 24
    setFrame(parts[0]!.canvas, frame, false)
    window.dispatchEvent(new Event('resize'))
    await repaint()
    expect(setMask.mock.calls.at(-1)).toEqual([expect.any(Array), 2])
    expect(setMask.mock.calls.at(-1)![0][0]).toEqual([0, 1])
    expect(silhouette(root)?.[1]).toEqual([])
    expect(failed).not.toHaveBeenCalled()
  } finally {
    hook.unmount()
    hidden.mockRestore()
    vi.useRealTimers()
  }
})

it('reduces over-budget fragmented rows once and restores individual pixels on the next sparse frame', () => {
  const { root, data, mask, parts, frame } = stage(256, 1, 2)
  const meter = { hits: 0, projections: 0, scanned: 0 }
  // Alternate the starting column every row. The 262,144 endpoints also exceed the bitmap expansion cap.
  for (let i = 0; i < data.length / 4; i++) data[4 * i + 3] = (i + (i >> 9)) % 2 ? 255 : 0
  const blank = readMask(root, meter, 2)
  expect(blank).toEqual(Array.from({ length: 256 }, () => []))
  expect(readMask(root, meter, 2)).toBe(blank)
  expect(meter).toEqual({ hits: 1, projections: 1, scanned: 262144 })
  expect(mask).toHaveBeenCalledOnce()
  const { canvas } = parts[0]!
  for (let i = 3; i < data.length; i += 4) data[i] = 255 - data[i]!
  setFrame(canvas, frame, false)
  expect(readMask(root, meter, 2)).toEqual(Array.from({ length: 256 }, () => [0, 256]))
  data.fill(0)
  data[3] = 255
  setFrame(canvas, frame, false)
  const precise = readMask(root, meter, 2)
  expect(precise).toHaveLength(512)
  expect(precise[0]).toEqual([0, 1])
  expect(precise[1]).toEqual([])
  expect(mask).toHaveBeenCalledTimes(3)
})

it('bounds device projections before merging overlapping fragmented copies', () => {
  const { root, data, mask, parts } = stage(128, 30, 2)
  for (const { box } of parts) box.x = 0
  for (let i = 7; i < data.length; i += 8) data[i] = 0
  const meter = { hits: 0, projections: 0, scanned: 0 }
  const rows = readMask(root, meter, 2)
  expect(rows).toEqual(Array.from({ length: 128 }, () => []))
  // Sixteen device layers reach the ceiling. Stop on the next scanline,
  // then use the ordinary CSS path for the full group with the same pixels.
  expect(meter.scanned).toBe(1_048_576 + 256 + 30 * 128 * 128)
  expect(readMask(root, meter)).toBe(rows)
  expect(meter.hits).toBe(30)
  expect(mask).toHaveBeenCalledOnce()
})

it('holds only matching CSS layers after a group exceeds the device projection limit', () => {
  vi.stubGlobal('devicePixelRatio', 2)
  const { root, frame, data, mask, parts, edge } = stage(406, 4, 2)
  // Four 812px surfaces with thin stripes exceed 1,048,576 unmerged
  // endpoints. Leave a solid strip and a transparent one as controls.
  frame.flat = {}
  for (let y = 0; y < edge; y++) for (let x = 0; x < edge; x++) {
    data[4 * (y * edge + x) + 3] = y < 40 ? 255 : y < 80 || x % 4 < 2 ? 0 : 255
  }
  const paint = () => parts.forEach(({ canvas }, i) => setFrame(canvas, frame, true, i > 0))
  const meter = { hits: 0, projections: 0, scanned: 0 }
  const read = () => readMask(root, meter, 2)
  paint()
  const current = read()
  expect(current).toHaveLength(406)
  expect(current[0]).toEqual([0, 1624])
  expect(current[30]).toEqual([])
  const { projections, scanned } = meter
  parts.forEach(({ canvas }, i) => invalidateFrame(canvas, true, i > 0))
  expect(read() === current).toBe(true)
  expect(read() === current).toBe(true)
  expect(meter).toEqual({ hits: 8, projections, scanned })
  expect(mask).toHaveBeenCalledOnce()

  parts[1]!.box.x++
  expect(read()[0]).toEqual([0, 406, 812, 1624])
  parts[1]!.box.x--
  invalidateFrame(parts[3]!.canvas, false, true)
  expect(read()[0]).toEqual([0, 406, 812, 1218])
  vi.stubGlobal('devicePixelRatio', 1)
  expect(read().every(row => !row.length)).toBe(true)
  vi.stubGlobal('devicePixelRatio', 2)
  expect(read().every(row => !row.length)).toBe(true)
  expect(mask).toHaveBeenCalledOnce()

  data.fill(0)
  data[3] = 255
  paint()
  const precise = read()
  expect(precise).toHaveLength(812)
  expect(precise[0]).toEqual([0, 1, 812, 813, 1624, 1625, 2436, 2437])
  expect(mask).toHaveBeenCalledTimes(2)
})

it('does not carry a normal CSS projection into a new device mask during a handoff', () => {
  vi.stubGlobal('devicePixelRatio', 2)
  const { root, frame, parts, mask } = stage(8, 1, 2)
  const { canvas } = parts[0]!
  frame.flat = {}
  setFrame(canvas, frame)
  expect(readMask(root)[0]).toEqual([0, 8])
  invalidateFrame(canvas, true)
  const physical = readMask(root, undefined, 2)
  expect(physical).toHaveLength(16)
  expect(physical.every(row => !row.length)).toBe(true)
  expect(mask).toHaveBeenCalledOnce()
})

it('switches between columns, row runs and CSS without publishing a rotated silhouette', async () => {
  vi.useFakeTimers()
  vi.stubGlobal('devicePixelRatio', 2)
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  const { root, data, mask, frame, parts } = stage(128, 1, 2)
  // Alternating a single pixel at x=0 defeats whole-row runs. A logical
  // centre sample would erase every stripe and all the overlay bounds.
  for (let i = 7; i < data.length; i += 8) data[i] = 0
  for (let y = 0; y < 256; y += 2) data[y * 256 * 4 + 3] = 0
  const setMask = vi.fn(async (..._args: Parameters<NonNullable<Desktop['setMask']>>) => {})
  const host = { setMask } as unknown as Desktop
  const ref = { current: root }, failed = vi.fn()
  const hook = renderHook(() => useHitMap(host, ref, 'mark', false, failed, 2))
  const resize = () => act(async () => {
    window.dispatchEvent(new Event('resize'))
    await vi.advanceTimersByTimeAsync(48)
  })
  try {
    await resize()
    const first = setMask.mock.calls[0]!
    expect(first.slice(1)).toEqual([2, undefined, 256])
    expect(first[0]).toHaveLength(256)
    expect(first[0][0]).toEqual(Array.from({ length: 256 }, (_, n) => n + 1))
    expect(first[0][1]).toEqual([])
    expect(first[0][2]).toEqual([0, 256])
    expect(silhouette(root)).toEqual(Array.from({ length: 128 }, () => [0, 128]))
    await resize()
    expect(setMask).toHaveBeenCalledOnce()
    vi.stubGlobal('devicePixelRatio', 1)
    await resize()
    expect(setMask.mock.calls.at(-1)).toEqual([Array.from({ length: 128 }, () => [])])
    vi.stubGlobal('devicePixelRatio', 2)
    await resize()
    expect(setMask.mock.calls.at(-1)).toEqual(first)
    expect(mask).toHaveBeenCalledOnce()
    for (let y = 0; y < 256; y += 2) data[y * 256 * 4 + 3] = 255
    setFrame(parts[0]!.canvas, frame, false)
    await resize()
    expect(setMask.mock.calls.at(-1)!.slice(1)).toEqual([2, [256]])
    expect(first[0][0]).toHaveLength(256)
    expect(failed).not.toHaveBeenCalled()
  } finally {
    hook.unmount()
    hidden.mockRestore()
    vi.useRealTimers()
  }
})

it('keeps 2x checkerboard pixels, updates the silhouette and releases bitmap metadata on resize', async () => {
  vi.useFakeTimers()
  vi.stubGlobal('devicePixelRatio', 2)
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  const { root, data, mask, frame, parts } = stage(128, 1, 2)
  for (let i = 0; i < data.length / 4; i++) data[4 * i + 3] = (i + (i >> 8)) % 2 ? 255 : 0
  const setMask = vi.fn(async (..._args: Parameters<NonNullable<Desktop['setMask']>>) => {})
  const host = { setMask } as unknown as Desktop
  const ref = { current: root }, failed = vi.fn()
  const hook = renderHook(() => useHitMap(host, ref, 'check', false, failed, 2))
  const resize = () => act(async () => {
    window.dispatchEvent(new Event('resize'))
    await vi.advanceTimersByTimeAsync(48)
  })
  try {
    await resize()
    const words = Array.from({ length: 256 }, (_, y) => Array(16).fill(y % 2 ? 0x5555 : 0xaaaa))
    expect(setMask.mock.calls[0]).toEqual([words, 2, undefined, undefined, 256])
    expect(silhouette(root)).toEqual(Array.from({ length: 128 }, () => [0, 128]))
    await resize()
    expect(setMask).toHaveBeenCalledOnce()
    expect(mask).toHaveBeenCalledOnce()
    vi.stubGlobal('devicePixelRatio', 1)
    await resize()
    expect(setMask.mock.calls.at(-1)).toEqual([Array.from({ length: 128 }, () => [])])
    vi.stubGlobal('devicePixelRatio', 2)
    await resize()
    expect(setMask.mock.calls.at(-1)).toEqual([words, 2, undefined, undefined, 256])
    data.fill(0)
    setFrame(parts[0]!.canvas, frame, false)
    await resize()
    expect(setMask.mock.calls.at(-1)).toEqual([Array.from({ length: 256 }, () => []), 2])
    expect(silhouette(root)?.[0]).toEqual([])
    expect(failed).not.toHaveBeenCalled()
  } finally {
    hook.unmount()
    hidden.mockRestore()
    vi.useRealTimers()
  }
})
