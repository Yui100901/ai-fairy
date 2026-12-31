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

const initial = { ms: 300, spin: 0, impacts: [40], hard: false, glide: false, progress: { step: 1, hits: 0, falling: true } }
it('binds one sketch and monotone progress deltas to the same version, opening and release', async () => {
  const show = vi.fn()
  let late!: () => void
  invoke.mockImplementationOnce(async (command, { started, schema, revision, requestId, velocity }) => {
    expect(command).toBe('toss_pet')
    expect(velocity).toEqual([-950, 0])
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
  expect(await desktop!.toss!([-950, 0], 9, show)).toMatchObject({ status: 'landed', revision: 9 })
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
    expect(await desktop!.toss!([900, 350], 8, vi.fn())).toEqual({ status: 'cancelled' })
  }
})
