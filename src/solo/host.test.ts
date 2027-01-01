// @vitest-environment jsdom
import { invoke } from '@tauri-apps/api/core'
import { afterEach, expect, it, vi } from 'vitest'
import type { DragCheck } from '../pet/drag'
import { defaults } from '../profiles/model'
import { soloHost } from './host'

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }))
afterEach(() => { vi.resetAllMocks() })

const desktop = soloHost(defaults().pets[0]!)
const check = { schema: 1 as const, revision: 1, grip: false }
const sample: DragCheck['sample'] = { anchor: [96, 92], local: [171, 167], scale: 1.5, at: 2000 }

it('verifies only this standalone move, omitting house authority and revision', async () => {
  vi.mocked(invoke).mockResolvedValueOnce(17).mockResolvedValueOnce(true)
  const ticket = await desktop.drag()
  expect(ticket).toBe(17)
  if (typeof ticket !== 'number') throw Error('missing ticket')
  await expect(desktop.confirmDrag!({ ...check, ticket, sample })).resolves.toBe(true)
  expect(vi.mocked(invoke).mock.calls).toEqual([
    ['solo_drag', { schema: 1 }],
    ['solo_confirm_drag', { request: { schema: 1, ticket, sample } }],
  ])
})

it('keeps the platform-only fallback, never accepting a malformed move number', async () => {
  vi.mocked(invoke).mockResolvedValueOnce(null)
  await expect(desktop.drag()).resolves.toBeUndefined()
  for (const value of [false, '2', undefined, 0, -1, 1.5, 0x1_0000_0000, NaN]) {
    vi.mocked(invoke).mockResolvedValueOnce(value)
    await expect(desktop.drag()).rejects.toThrow('无法核对')
  }
})

it('rejects absent tickets, grips and non-boolean movement confirmation', async () => {
  await expect(desktop.confirmDrag!(check)).resolves.toBe(false)
  await expect(desktop.confirmDrag!({ ...check, grip: true, ticket: 1 })).resolves.toBe(false)
  expect(invoke).not.toHaveBeenCalled()
  for (const value of [null, undefined, false, 1, 'true']) {
    vi.mocked(invoke).mockResolvedValueOnce(value)
    await expect(desktop.confirmDrag!({ ...check, ticket: 1 })).resolves.toBe(false)
  }
})

it('limits X11 motion to this standalone ticket and local anchor', async () => {
  await desktop.trackDrag!({ schema: 1, ticket: 17, revision: 9, anchor: [90, 43] })
  expect(vi.mocked(invoke).mock.calls).toEqual([
    ['solo_track_drag', { request: { schema: 1, ticket: 17, anchor: [90, 43] } }],
  ])
})
