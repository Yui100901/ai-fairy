// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Fairy } from './Fairy'
import { getFrame, paintGeneration } from './frame'
import { autoView } from './model3d'
import { freeModelSlots } from './modelPlayer'
import { modelLimit } from './modelBudget'

const invoke = vi.hoisted(() => vi.fn())
const openScene = vi.hoisted(() => vi.fn())
vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => true, invoke }))
vi.mock('./three', () => ({ openScene }))

const idle = {
  packId: 'p', instanceId: 'codex', ownerRevision: 3, revision: 4, purpose: 'desktop', target: 'desktop/0',
  appearance: 'codex', size: 164, pose: 'idle', action: 'idle',
} as const
const touch = { action: 'core:touched', pose: 'happy', round: 1, sourceId: 'builtin' } as const
const model = { type: 'glb', assetId: 0, view: autoView, clips: {}, animations: [], expressions: [] }
const plan = { resolvedAction: 'idle', model, modelRevision: 'v1', posterAvailable: false, regions: [], candidates: [] }
const run = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); await vi.dynamicImportSettled() })
function actor() {
  let live = 1
  return {
    animated: true, update: vi.fn(), seek: vi.fn(), project: vi.fn(() => ({ x: .6, y: .3 })),
    spatial: { pick: vi.fn() }, draw: vi.fn(() => document.createElement('canvas')),
    dispose: vi.fn(() => { live = 0 }),
    stats: () => ({ scenes: live, animations: live, clocks: live, contexts: live,
      textures: 0, geometries: live, estimatedBytes: live * 512, cachedBytes: 0 }),
  }
}
beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    clearRect: vi.fn(), drawImage: vi.fn(),
    getImageData: () => ({ width: 1, height: 1, data: new Uint8ClampedArray([0, 0, 0, 255]) }),
  } as unknown as CanvasRenderingContext2D)
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  invoke.mockReset()
  openScene.mockReset()
  expect(freeModelSlots()).toBe(modelLimit)
})

async function setup() {
  const first = actor(), second = actor()
  openScene.mockResolvedValueOnce(first).mockResolvedValue(second)
  const pending: ((value: unknown) => void)[] = []
  invoke.mockImplementation(async name => {
    if (name === 'read_pack_model') return new ArrayBuffer(16)
    if (name === 'resolve_pack_action') return new Promise(resolve => pending.push(resolve))
    throw Error(name)
  })
  const paint = vi.fn()
  const view = render(<Fairy {...idle} onPaint={paint} />)
  const canvas = view.container.querySelector('canvas')!
  type Desktop = Extract<React.ComponentProps<typeof Fairy>, { purpose: 'desktop' | 'group' }>
  const change = (patch: Partial<Desktop> = {}) =>
    view.rerender(<Fairy {...idle} {...touch} {...patch} onPaint={paint} />)
  pending.shift()!(plan)
  await run()
  const frame = getFrame(canvas)!
  expect(frame.spatial).toBeDefined()
  return { first, second, canvas, frame, paint, change, pending, unmount: view.unmount }
}

it('keeps one live desktop scene through a core switch and retires the old hit only on the new paint', async () => {
  const { first, canvas, frame, paint, change, pending } = await setup()
  const generation = paintGeneration(frame)
  change()
  await run(180)
  expect(getFrame(canvas)).toBe(frame)
  expect(frame.alphaAt(.4, .3)).toBe(255)
  expect(frame.project?.('ear')).toEqual({ x: .6, y: .3 })
  expect(paintGeneration(frame)).toBe(generation)
  expect(first.draw).toHaveBeenCalledOnce()
  expect(paint).toHaveBeenCalledOnce()
  pending.shift()!(plan)
  await run()
  expect(openScene).toHaveBeenCalledOnce()
  expect(first.update).toHaveBeenLastCalledWith('touched', undefined, false)
  expect(first.draw).toHaveBeenCalledTimes(2)
  expect(paint).toHaveBeenCalledTimes(2)
  expect(getFrame(canvas)).not.toBe(frame)
  expect(paintGeneration(frame)).toBeUndefined()
  expect(frame.alphaAt(.4, .3)).toBe(0)
  expect(frame.project?.('ear')).toBeUndefined()
})

it('applies only the newest resolved action and rejects the previous one', async () => {
  const { first, canvas, frame, change, pending } = await setup()
  change()
  await run(80)
  change({ action: 'core:happy', round: 2 })
  pending[0]!(plan)
  await run(80)
  expect(getFrame(canvas)).toBe(frame)
  expect(first.update).toHaveBeenCalledOnce()
  pending[1]!(plan)
  await run()
  expect(first.update).toHaveBeenLastCalledWith('happy', undefined, false)
  expect(openScene).toHaveBeenCalledOnce()
})

it('does not reset the 400ms deadline on repeated switches or revive expired resources', async () => {
  const { first, canvas, frame, change, pending } = await setup()
  change()
  await run(300)
  change({ round: 2 })
  await run(99)
  expect(getFrame(canvas)).toBe(frame)
  await run(1)
  expect(getFrame(canvas)).toBeNull()
  expect(first.dispose).toHaveBeenCalledOnce()
  expect(freeModelSlots()).toBe(modelLimit)
  pending[1]!(plan)
  await run()
  expect(openScene).toHaveBeenCalledTimes(2)
})

it.each(['hide', 'owner', 'outfit', 'revision', 'source', 'group', 'target', 'pose', 'unmount'] as const)(
  'revokes the pending scene immediately on %s', async reason => {
    const { first, canvas, frame, change, pending, unmount } = await setup()
    change()
    expect(getFrame(canvas)).toBe(frame)
    switch (reason) {
      case 'hide':
        vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
        document.dispatchEvent(new Event('visibilitychange'))
        break
      case 'owner': change({ ownerRevision: 4 }); break
      case 'outfit': change({ packId: 'q' }); break
      case 'revision': change({ revision: 5 }); break
      case 'source': change({ sourceId: 'other' }); break
      case 'group': change({ purpose: 'group' }); break
      case 'target': change({ target: 'desktop/1' }); break
      case 'pose': change({ localPose: 'touch:head' }); break
      case 'unmount': unmount(); break
    }
    expect(getFrame(canvas)).toBeNull()
    expect(first.dispose).toHaveBeenCalledOnce()
    pending[0]!(plan)
    await run(500)
    expect(openScene).toHaveBeenCalledOnce()
    expect(freeModelSlots()).toBe(modelLimit)
  })

it('requires the same resolved model revision and never borrows an old context after reinstall', async () => {
  const { first, change, pending } = await setup()
  change()
  expect(first.dispose).not.toHaveBeenCalled()
  pending[0]!({ ...plan, modelRevision: 'v2' })
  await run()
  expect(first.dispose).toHaveBeenCalledOnce()
  expect(openScene).toHaveBeenCalledTimes(2)
  expect(invoke).toHaveBeenLastCalledWith('read_pack_model', { packId: 'p', assetId: 0, revision: 'v2' })
})

it('releases the old scene on plan rejection and never announces its pose as a new action', async () => {
  const { first, change, canvas, frame } = await setup()
  invoke.mockRejectedValueOnce(Error('not authorized'))
  change()
  await run()
  expect(getFrame(canvas)).not.toBe(frame)
  expect(paintGeneration(frame)).toBeUndefined()
  expect(first.dispose).toHaveBeenCalledOnce()
})

it.each(['before', 'after'])('releases a lost context %s transfer and never draws the lost actor again', async phase => {
  const { first, canvas, change, pending } = await setup()
  const lost = openScene.mock.calls[0]![2]
  change()
  if (phase === 'after') {
    pending[0]!(plan)
    await run()
  }
  const last = getFrame(canvas)
  const count = first.draw.mock.calls.length
  lost('三维画布已失去 WebGL 2 上下文')
  if (phase === 'before') pending[0]!(plan)
  await run(600)
  expect(getFrame(canvas)).not.toBe(last)
  expect(first.draw).toHaveBeenCalledTimes(count)
  expect(first.dispose).toHaveBeenCalledOnce()
  expect(openScene).toHaveBeenCalledOnce()
})

it('starts each accepted clip at zero, including repeated rounds of the same action', async () => {
  const { first, change, pending } = await setup()
  const clip = { index: 0, weight: 1, cut: { mode: 'hold', markers: [], inMs: 100, outMs: 800 } }
  const bound = {
    ...plan, model: { ...model, animations: [{ name: 'test', duration: 1 }] },
    requestedAction: touch.action,
    modelBinding: { revision: 'v1', packId: 'p', slots: [{ action: touch.action, clips: [clip] }] },
  }
  for (const round of [1, 2]) {
    change({ round })
    const before = first.seek.mock.calls.length
    await run(220)
    expect(first.seek).toHaveBeenCalledTimes(before)
    pending.shift()!(bound)
    await run()
    expect(first.seek).toHaveBeenLastCalledWith(expect.objectContaining({ elapsedMs: 0 }))
    await run(150)
    expect(first.seek.mock.lastCall?.[0].elapsedMs).toBeGreaterThan(0)
  }
  expect(openScene).toHaveBeenCalledOnce()
})

it('rejects an overdue plan even if the event loop has not delivered the timeout yet', async () => {
  const { first, change, pending } = await setup()
  const start = performance.now()
  change()
  vi.spyOn(performance, 'now').mockReturnValue(start + 430)
  pending[0]!(plan)
  await run()
  expect(first.dispose).toHaveBeenCalledOnce()
  expect(openScene).toHaveBeenCalledTimes(2)
})
