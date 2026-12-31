import { expect, it, vi } from 'vitest'
import { interpolate, rehearse, type Preview, type TossInput } from './tossSimulation'

const invoke = vi.hoisted(() => vi.fn())
vi.mock('@tauri-apps/api/core', () => ({ invoke, isTauri: () => true }))

const input: TossInput = { preset: 'glide', speed: -950, height: 460, side: 'peek' }
const planned: Preview = {
  schema: 1, requestId: 1, ms: 80, spin: 0, walls: [], reference: null,
  points: [[0, 0, 460], [40, -15, 460], [80, -40, 430]],
  stages: [[0, 'falling'], [20, 'collision'], [80, 'peek']],
}

it('requests once and interpolates positions without inferring phases or sides from speed', async () => {
  invoke.mockImplementationOnce((_cmd, { request }) => ({ ...planned, requestId: request.requestId }))
  const plan = await rehearse(input)
  expect(invoke.mock.calls).toEqual([['rehearse_toss', { request: { schema: 1, requestId: plan.requestId, ...input } }]])
  const frames = interpolate(plan)
  expect(frames[0]?.phase).toBe('falling')
  expect(frames[2]).toMatchObject({ phase: 'collision', x: -7.5, y: 460 })
  expect(frames.at(-1)).toMatchObject({ edge: 'peek', x: -40, y: 430 })
})

it.each([{ schema: 2 }, { requestId: 0 }, { ms: 4100 }, { points: Array(121) }, { stages: [] }])(
  'rejects stale, incompatible and oversized replies %#', async patch => {
    invoke.mockImplementationOnce((_cmd, { request }) => ({ ...planned, requestId: request.requestId, ...patch }))
    await expect(rehearse(input)).rejects.toThrow('试抛回执已失效')
  })
