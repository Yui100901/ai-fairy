import { expect, it, vi } from 'vitest'
import { quota as api } from './quota'

const { ipc } = vi.hoisted(() => ({ ipc: vi.fn() }))
vi.mock('@tauri-apps/api/core', () => ({
  isTauri: () => true, invoke: ipc,
  Channel: class { constructor(readonly emit: (kind: string) => void) {} },
}))
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn() }))
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: vi.fn() }))

it('exposes only manual wallet reads, scoped preferences, renderer facts and ticket answers', async () => {
  const native = api.reminders!
  ipc.mockResolvedValueOnce(32)
  const key = await native.listen(vi.fn(), { disabled: [], hidden: [] })
  await native.presence(key, false, ['codex'], true)
  await native.edit(key, 8, { kind: 'refresh', source: 'codex' })
  await native.attach(vi.fn())
  await native.respond(77, true)
  await native.dispose(key)
  await api.read('dsh', 'codex')
  expect(ipc.mock.calls).toEqual([
    ['quota_listen', { events: expect.any(Object), legacy: { disabled: [], hidden: [] } }],
    ['quota_presence', { key: 32, busy: false, blocked: ['codex'], hidden: true }],
    ['quota_preferences', { key: 32, revision: 8, edit: { kind: 'refresh', source: 'codex' } }],
    ['quota_attach', { events: expect.any(Object) }],
    ['quota_response', { ticket: 77, accepted: true }],
    ['quota_dispose', { key: 32 }],
    ['read_quota', { runtime: 'dsh', petId: 'codex' }],
  ])
})
