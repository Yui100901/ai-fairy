// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { pngBytes, readPng } from './png'
import { testPng } from './pngFixture'
import { playStrips } from './strips'

const invoke = vi.hoisted(() => vi.fn())
vi.mock('@tauri-apps/api/core', () => ({ invoke }))

afterEach(() => {
  invoke.mockReset()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it('parses exact view bounds and refuses short, corrupt, oversized or mismatched responses', () => {
  const body = testPng('tail', 5)
  const padded = new Uint8Array(body.length + 8)
  padded.set(body, 3)
  const view = new DataView(padded.buffer, 3, body.length)
  expect(pngBytes(view, 5)).toEqual(testPng('tail'))
  expect(pngBytes(body.buffer, 5)).toEqual(testPng('tail'))
  for (const offset of [0, 4, 6, 8, 11, 12]) {
    const bad = body.slice()
    bad[offset] = 255
    expect(() => pngBytes(bad, 5)).toThrow()
  }
  for (const expected of [0, 1, 6, 7, 5.5]) expect(() => pngBytes(body, expected)).toThrow()
  for (const len of [0, 11, 12, body.length - 1]) expect(() => pngBytes(body.subarray(0, len), 5)).toThrow()
  expect(() => pngBytes('YQ==' as unknown as ArrayBuffer)).toThrow()
  const oversized = new Uint8Array(1024 ** 2 + 1)
  oversized.set(testPng())
  expect(() => pngBytes(oversized)).toThrow()
})

it('coalesces only live reads for the same pack, generation and resource, with separate bitmap lifetimes', async () => {
  const close = vi.fn()
  vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ close })))
  invoke.mockResolvedValue(testPng())
  let active = true
  const stale = readPng('pack', 1, 4, () => active)
  const survivor = readPng('pack', 1, 4, () => true)
  active = false
  const other = readPng('pack', 1, 5, () => true)
  const foreign = readPng('other', 1, 4, () => true)
  expect(invoke).toHaveBeenCalledTimes(3)
  expect(await stale).toBeUndefined()
  for (const read of [survivor, other, foreign]) (await read)!.close()
  expect(close).toHaveBeenCalledTimes(3)
  const again = await readPng('pack', 1, 4, () => true)
  expect(invoke).toHaveBeenCalledTimes(4)
  again!.close()
})

it('does not queue a third strip during a slow prefetch and closes a retired decode exactly once', async () => {
  vi.useFakeTimers()
  const close = vi.fn(), paint = vi.fn(), fallback = vi.fn()
  const pending: (() => void)[] = []
  vi.stubGlobal('createImageBitmap', () => new Promise(resolve => pending.push(() => resolve({ close }))))
  invoke.mockResolvedValue(testPng('sheet', 6))
  const stop = playStrips('pack', { kind: 'strip', assetId: 1, fps: 10, perStrip: 6, frameCount: 18,
    hasAudio: false, hasPoster: false }, paint, fallback)
  await vi.advanceTimersByTimeAsync(1)
  pending.shift()!()
  await vi.advanceTimersByTimeAsync(5000)
  expect(paint).toHaveBeenCalledTimes(6)
  expect(invoke).toHaveBeenCalledTimes(2)
  stop()
  expect(close).toHaveBeenCalledOnce()
  pending.shift()!()
  await vi.advanceTimersByTimeAsync(5000)
  expect(close).toHaveBeenCalledTimes(2)
  expect(paint).toHaveBeenCalledTimes(6)
  expect(fallback).not.toHaveBeenCalled()
})
