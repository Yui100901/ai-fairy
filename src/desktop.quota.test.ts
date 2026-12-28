import { expect, it, vi } from 'vitest'
import { desktop } from './desktop'

const { ipc } = vi.hoisted(() => ({ ipc: vi.fn() }))
vi.mock('@tauri-apps/api/core', () => ({
  isTauri: () => true, invoke: ipc,
  Channel: class { constructor(readonly emit: (kind: string) => void) {} },
}))
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn() }))
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: vi.fn() }))

it('binds only Codex reads to the current registration and ignores retired events', async () => {
  const api = desktop!.quota!
  const heard = vi.fn()
  let id = 0
  const channels: Array<{ emit: (kind: string) => void }> = []
  ipc.mockImplementation(async (method, args) => {
    if (method === 'watch_quota') {
      channels.push(args.events)
      return ++id
    }
  })
  const first = api.observe!(heard)
  await api.read('codex')
  expect(ipc).toHaveBeenLastCalledWith('read_quota', { runtime: 'codex', watchId: 1 })
  const second = api.observe!(heard)
  ;(await first)()
  const stop = await second
  channels[0]!.emit('account')
  channels[1]!.emit('limits')
  expect(heard.mock.calls).toEqual([['limits']])
  expect(ipc).toHaveBeenCalledWith('stop_quota_watch', { watchId: 1 })
  await api.read('antigravity')
  expect(ipc).toHaveBeenLastCalledWith('read_quota', { runtime: 'antigravity', watchId: undefined })
  await api.read('codex')
  expect(ipc).toHaveBeenLastCalledWith('read_quota', { runtime: 'codex', watchId: 2 })
  stop()
  channels[1]!.emit('account')
  expect(heard).toHaveBeenCalledOnce()
  expect(ipc).toHaveBeenLastCalledWith('stop_quota_watch', { watchId: 2 })
})

it('keeps normal reads available when a host cannot watch', async () => {
  ipc.mockRejectedValueOnce('unsupported')
  const api = desktop!.quota!
  const stop = await api.observe!(vi.fn())
  await api.read('codex')
  expect(ipc).toHaveBeenLastCalledWith('read_quota', { runtime: 'codex', watchId: undefined })
  stop()
})
