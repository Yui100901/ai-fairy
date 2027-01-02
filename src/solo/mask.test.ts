// @vitest-environment jsdom
import { invoke } from '@tauri-apps/api/core'
import { expect, it, vi } from 'vitest'
import { publishMask } from '../pet/hitMap'
import { defaults } from '../profiles/model'
import { soloHost } from './host'

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }))

it('keeps the current silhouette when a delayed write outlives a solo service refresh', async () => {
  let finish!: () => void
  vi.mocked(invoke).mockImplementationOnce(() => new Promise<void>(done => { finish = done }))
  const pet = defaults().pets[0]!
  const first = soloHost(pet)
  const refreshed = soloHost({ ...pet, revision: pet.revision + 1 })
  const failed = vi.fn()
  const loading = [[], []]
  const visible = [[], [1, 4]]
  const pending = publishMask(first, loading, failed)
  await publishMask(first, [], failed)
  await publishMask(refreshed, visible, failed, 2)
  expect(invoke).toHaveBeenCalledTimes(1)
  finish()
  await pending

  expect(vi.mocked(invoke).mock.calls).toEqual([
    ['solo_hit_map', { rows: loading }],
    ['solo_hit_map', { rows: visible, scale: 2 }],
  ])
  expect(failed).not.toHaveBeenCalled()
})

it('sends repeated 2x rows through the existing solo command and clears counts on a plain update', async () => {
  const solo = soloHost(defaults().pets[0]!)
  const rows = [Array.from({ length: 256 }, (_, i) => i)]
  const failed = vi.fn()
  let finish!: () => void
  vi.mocked(invoke).mockImplementationOnce(() => new Promise<void>(done => { finish = done }))
  const pending = publishMask(solo, rows, failed, 2, [256])
  expect(invoke).toHaveBeenLastCalledWith('solo_hit_map', { rows, scale: 2, rowCounts: [256] })
  await publishMask(solo, [[], ...rows], failed, 2, [1, 255])
  await publishMask(solo, [[]], failed)
  finish()
  await pending
  expect(vi.mocked(invoke).mock.calls.at(-1)).toEqual(['solo_hit_map', { rows: [[]] }])
  expect(failed).not.toHaveBeenCalled()
})

it('keeps the latest column height paired with its own frame through a delayed solo refresh', async () => {
  const pet = defaults().pets[0]!
  const first = soloHost(pet), next = soloHost({ ...pet, revision: pet.revision + 1 })
  const failed = vi.fn(), stop = vi.fn()
  let finish!: () => void
  vi.mocked(invoke).mockClear().mockImplementationOnce(() => new Promise<void>(done => { finish = done }))
  const pending = publishMask(first, [[]], stop)
  await publishMask(first, [[0, 1]], failed, 2, [256])
  const columns = Array.from({ length: 256 }, (_, x) => x % 2 ? [0, 258] : [])
  await publishMask(next, columns, failed, 2, undefined, 258)
  expect(invoke).toHaveBeenCalledOnce()
  finish()
  await pending
  expect(vi.mocked(invoke).mock.calls.at(-1)).toEqual(['solo_hit_map', { rows: columns, scale: 2, columnHeight: 258 }])
  await publishMask(next, [], failed)
  expect(vi.mocked(invoke).mock.calls.at(-1)).toEqual(['solo_hit_map', { rows: [] }])
  expect(failed).not.toHaveBeenCalled()
  expect(stop).not.toHaveBeenCalled()
})

it('replaces a queued column payload with bitmap words and removes the width on clear', async () => {
  const pet = defaults().pets[0]!
  const first = soloHost(pet), refreshed = soloHost({ ...pet, revision: pet.revision + 1 })
  const failed = vi.fn()
  let finish!: () => void
  vi.mocked(invoke).mockClear().mockImplementationOnce(() => new Promise<void>(done => { finish = done }))
  const pending = publishMask(first, [[]], failed)
  await publishMask(first, [[0, 2]], failed, 2, undefined, 2)
  const rows = Array.from({ length: 256 }, (_, y) => Array(16).fill(y % 2 ? 0xaaaa : 0x5555))
  await publishMask(refreshed, rows, failed, 2, undefined, undefined, 256)
  expect(invoke).toHaveBeenCalledOnce()
  finish()
  await pending
  expect(vi.mocked(invoke).mock.calls.at(-1)).toEqual(['solo_hit_map', { rows, scale: 2, bitmapWidth: 256 }])
  await publishMask(refreshed, [], failed)
  expect(vi.mocked(invoke).mock.calls.at(-1)).toEqual(['solo_hit_map', { rows: [] }])
  expect(failed).not.toHaveBeenCalled()
})
