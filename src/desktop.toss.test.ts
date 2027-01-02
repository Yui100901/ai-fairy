// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'
import { desktop } from './desktop'

const invoke = vi.hoisted(() => vi.fn())
vi.mock('@tauri-apps/api/core', async importOriginal => ({
  ...await importOriginal<typeof import('@tauri-apps/api/core')>(),
  isTauri: () => true,
  invoke,
  Channel: class { constructor(readonly send: (value: unknown) => void) {} },
}))

const grant = { schema: 1 as const, requestId: 74, revision: 9, fast: true }
const initial = { ms: 300, spin: 0, impacts: [40], hard: false, glide: false, progress: { step: 1, hits: 0, falling: true } }
it('binds one sketch and monotone progress deltas to the same version, opening and release', async () => {
  const show = vi.fn()
  let late!: () => void
  invoke.mockImplementationOnce(async (command, { started, schema, revision, requestId, velocity }) => {
    expect(command).toBe('toss_pet')
    expect(velocity).toBeUndefined()
    expect(requestId).toBe(grant.requestId)
    expect(schema).toBe(1)
    const stamp = { schema, requestId, revision }
    const start = { ...stamp, kind: 'start', flight: initial }
    const impact = { ...stamp, kind: 'progress', progress: { step: 2, hits: 1, falling: true } }
    for (const msg of [impact, { ...start, schema: 2 }, { ...start, revision: 0 }, { ...start, requestId: 0 }]) started.send(msg)
    expect(show).not.toHaveBeenCalled()
    started.send(start)
    started.send(start)
    started.send(impact)
    started.send(impact)
    late = () => started.send({ ...impact, progress: { step: 3, hits: 2, falling: true } })
    return { ...stamp, status: 'landed' }
  })
  expect(await desktop!.toss!(grant, 9, show)).toMatchObject({ status: 'landed', revision: 9 })
  late()
  expect(show.mock.calls).toEqual([[initial], [{ ...initial, progress: { step: 2, hits: 1, falling: true } }]])
})

it('drops stale terminal responses and unsupported Boolean receipts', async () => {
  for (const patch of [true, { requestId: 0 }, { schema: 0 }, { revision: 7 }]) {
    invoke.mockImplementationOnce(async (_cmd, { started, schema, revision, requestId }) => {
      const stamp = { schema, revision, requestId }
      started.send({ ...stamp, kind: 'start', flight: initial })
      return patch === true ? true : { ...stamp, status: 'landed', ...patch }
    })
    expect(await desktop!.toss!({ ...grant, revision: 8 }, 8, vi.fn())).toEqual({ status: 'cancelled' })
  }
})

it('accepts only a true displacement proof or an explicit platform fallback', async () => {
  const request = { schema: 1 as const, revision: 2, grip: false }
  for (const value of [true, false, null, undefined, { moved: true }]) {
    invoke.mockResolvedValueOnce(value)
    expect(await desktop!.confirmDrag!(request)).toBe(value === null ? null : value === true)
    expect(invoke).toHaveBeenLastCalledWith('confirm_pet_drag', { request })
  }
})

it('submits the raw velocity only when unlocking the grip and never reuses a retired revision', async () => {
  invoke.mockResolvedValueOnce(grant)
  expect(await desktop!.releaseGrip!([9000, -300], 9)).toEqual(grant)
  expect(invoke).toHaveBeenLastCalledWith('set_pet_interaction',
    { active: false, choice: undefined, release: { schema: 1, revision: 9, velocity: [9000, -300] }, focus: undefined })
  invoke.mockResolvedValueOnce(grant)
  expect(await desktop!.releaseGrip!([0, 0], 10)).toBeUndefined()
  const calls = invoke.mock.calls.length
  expect(await desktop!.toss!(grant, 10, vi.fn())).toEqual({ status: 'cancelled' })
  expect(invoke.mock.calls.length).toBe(calls)
})
