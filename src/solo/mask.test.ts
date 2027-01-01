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
