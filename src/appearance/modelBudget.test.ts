// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { modelClock, modelPool, modelQuality, type Workload } from './modelBudget'

const work: Workload = { size: 500, dpr: 2, action: 'playing', reduced: false }
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers() })

it('shares only input, bounds simultaneous targets and drops the last reference on disposal', async () => {
  const pool = modelPool()
  const read = vi.fn(async () => new ArrayBuffer(16))
  for (let i = 0; i < 3; i++) {
    const a = pool.acquire('pack/0', read)
    const b = pool.acquire('pack/0', read)
    expect(await a.bytes).toBe(await b.bytes)
    expect(() => pool.acquire('another/0', read)).toThrow(/画布已满/)
    expect(pool.active).toBe(2)
    a.release()
    a.release()
    expect(pool.entries).toBe(1)
    b.release()
    expect(pool.active).toBe(0)
    expect(pool.entries).toBe(0)
  }
  expect(read).toHaveBeenCalledTimes(3)
  const empty = pool.acquire('bad', async () => new ArrayBuffer(0))
  await expect(empty.bytes).rejects.toThrow(/为空/)
  empty.release()
  expect(pool.entries).toBe(0)
})

it('caps pixels and frame rate independently of display selection', () => {
  expect(modelQuality(work, 0)).toEqual({ edge: 768, fps: 24, physics: true })
  expect(modelQuality({ ...work, action: 'idle' }, 0).fps).toBe(12)
  expect(modelQuality({ ...work, size: 48 }, 0)).toMatchObject({ edge: 96, fps: 12 })
  expect(modelQuality({ ...work, lightweight: true }, 0)).toEqual({ edge: 320, fps: 8, physics: false })
  expect(modelQuality({ ...work, reduced: true }, 0)).toMatchObject({ fps: 0, physics: false })
})

it('draws once for stills, replaces a single animation timer and retires all work', () => {
  vi.useFakeTimers()
  const draw = vi.fn()
  const clock = modelClock(draw, vi.fn())
  clock.refresh(work, false)
  vi.advanceTimersByTime(5000)
  expect(draw).toHaveBeenCalledOnce()
  expect(vi.getTimerCount()).toBe(0)
  clock.refresh(work, true)
  clock.refresh(work, true)
  expect(vi.getTimerCount()).toBe(1)
  vi.advanceTimersByTime(1000)
  expect(draw).toHaveBeenCalledTimes(26)
  clock.refresh({ ...work, reduced: true }, true)
  expect(vi.getTimerCount()).toBe(0)
  clock.refresh(work, true)
  clock.dispose()
  vi.advanceTimersByTime(5000)
  const count = draw.mock.calls.length
  vi.advanceTimersByTime(10000)
  clock.refresh(work, true)
  expect(draw).toHaveBeenCalledTimes(count)
  expect(vi.getTimerCount()).toBe(0)
})

it('reduces the budget after consecutive slow frames and stops on the first render error', () => {
  vi.useFakeTimers()
  let now = 0
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  const fail = vi.fn()
  const draw = vi.fn(() => { now += 100 })
  const clock = modelClock(draw, fail)
  clock.refresh(work, true)
  vi.advanceTimersByTime(32)
  expect(draw).toHaveBeenLastCalledWith(320, 0.1, false)
  draw.mockImplementation(() => { throw Error('WebGL') })
  vi.advanceTimersByTime(5000)
  expect(fail).toHaveBeenCalledOnce()
  expect(vi.getTimerCount()).toBe(0)
})
