// @vitest-environment jsdom
import { listen } from '@tauri-apps/api/event'
import { afterEach, expect, it, vi } from 'vitest'

vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn() }))
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => ({ label: 'current-pet' }) }))
vi.mock('@tauri-apps/api/core', async original => ({
  ...await original<typeof import('@tauri-apps/api/core')>(), isTauri: () => true,
}))

afterEach(() => {
  vi.restoreAllMocks()
  vi.resetModules()
})

it('listens on the current pet window for both hosts and releases the same registration', async () => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Linux x86_64')
  const { desktop } = await import('../desktop')
  const { soloHost } = await import('../solo/host')
  const { defaults } = await import('../profiles/model')
  const solo = soloHost(defaults().pets[0]!)
  expect(solo.watchScale).toBe(desktop!.watchScale)
  const stop = vi.fn(), notify = vi.fn()
  vi.mocked(listen).mockResolvedValueOnce(stop)
  expect(await solo.watchScale!(notify)).toBe(stop)
  expect(listen).toHaveBeenCalledWith('pet-scale-changed', notify, { target: 'current-pet' })
})

it.each(['Windows NT', 'Macintosh'])('does not subscribe on %s', async agent => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(agent)
  expect((await import('./windowScale')).watchWindowScale).toBeUndefined()
})
