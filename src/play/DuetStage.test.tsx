// @vitest-environment jsdom
import { testPng } from '../appearance/pngFixture'
import { Blob as TestBlob } from 'node:buffer'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { defaults } from '../profiles/model'
import { DuetStage } from './DuetStage'
import { casting, placement, standardTake, stories } from './duets'
import catalog from '../appearance/duetActions.json'

const api = vi.hoisted(() => ({ invoke: vi.fn(), isTauri: () => true }))
vi.mock('@tauri-apps/api/core', () => api)
const active = new Set<number>()
const painted: number[][] = []
const advance = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
const sheet = (assetId: number, frameCount: number) => ({
  kind: 'strip', frameCount, assetId, perStrip: 6, fps: 12, hasAudio: false, hasPoster: false,
})
function pair() { return defaults().pets.slice(0, 2).map(p => ({ ...p, packId: 'same' })) }
function stage(reduced = false, pets = pair()) {
  return <DuetStage pets={pets} occupied={[]} close={vi.fn()} reduced={reduced} />
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('Blob', TestBlob)
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) { this.open = true },
    close(this: HTMLDialogElement) { this.open = false },
  })
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  vi.stubGlobal('matchMedia', () => Object.assign(new EventTarget(), { matches: false }))
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    clearRect: vi.fn(), drawImage: (bitmap: { id: number }, sx: number) => painted.push([bitmap.id, sx]),
  } as unknown as CanvasRenderingContext2D)
  vi.stubGlobal('createImageBitmap', vi.fn(async (blob: Blob) => {
    const id = Number(await blob.slice(8).text())
    active.add(id)
    return { width: 60, height: 12, id, close: () => active.delete(id) }
  }))
  api.invoke.mockImplementation(async (command, { action, assetId, index }) => {
    if (command === 'resolve_pack_action') {
      const first = action === 'duet:give'
      const match = first || action === 'duet:open'
      return { requestedAction: action, resolvedAction: match ? action : 'idle', candidates: match ? [first ? sheet(1, 180) : sheet(2, 12)] : [],
        regions: [], posterAvailable: false, idleStillId: null }
    }
    if (command === 'read_pack_strip') return testPng(String(100 * assetId + index), 6)
    throw Error('unexpected command')
  })
})
afterEach(() => {
  cleanup()
  expect(active.size).toBe(0)
  active.clear()
  painted.length = 0
  vi.clearAllMocks()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it('covers all roles and reflects the calibrated source point once', () => {
  expect(new Set(stories.flatMap(([, a, b]) => [a, b]))).toEqual(new Set(Object.keys(catalog)))
  const take = { ...standardTake(12, 0), x: 73, y: 41 }
  expect(placement(take).transform).toBe('translate(-73%, -41%)')
  expect(placement({ ...take, mirror: true }).transform).toBe('translate(-27%, -41%)')
})

it('uses different roles for same-pack originals and paints trimmed keyframes from the approved strips', async () => {
  render(stage())
  await advance()
  expect(painted).toEqual([[100, 0], [200, 0]])
  fireEvent.change(screen.getByLabelText('小白关键帧'), { target: { value: '133' } })
  fireEvent.change(screen.getByLabelText('星星关键帧'), { target: { value: '4' } })
  await advance()
  // 1-based authoring UI -> indices 132 (strip 22, local 0) and 3 (strip 0, local 3).
  expect(painted.slice(-2)).toEqual([[122, 0], [200, 30]])
  expect(screen.getByText('小白 · 第 133 / 180 帧')).toBeTruthy()
  expect(screen.getByText('星星 · 第 4 / 12 帧')).toBeTruthy()
  expect(active.size).toBe(2)
  fireEvent.click(screen.getByText('重新演出'))
  await advance(100)
  fireEvent.click(screen.getByText('结束演出'))
  await advance()
  expect(screen.getByText('开始演出')).toBeTruthy()
  fireEvent.click(screen.getByText('开始演出'))
  await advance(3500)
  expect(screen.getByText('重新演出')).toBeTruthy()
  expect(screen.getByText('小白 · 第 180 / 180 帧')).toBeTruthy()
  expect(screen.getByText('星星 · 第 12 / 12 帧')).toBeTruthy()
  expect(api.invoke.mock.calls.every(([cmd]) => ['resolve_pack_action', 'read_pack_strip'].includes(cmd))).toBe(true)
})

it('withdraws both players on an outfit change, falls back on a missing action and stops on removal', async () => {
  const view = render(stage())
  await advance()
  expect(active.size).toBe(2)
  const pets = pair()
  pets[0]!.packId = 'next'
  view.rerender(stage(false, pets))
  expect(active.size).toBe(0)
  await advance()
  expect(api.invoke).toHaveBeenCalledWith('resolve_pack_action', { packId: 'next', petId: pets[0]!.id, sourceId: 'builtin', action: 'duet:give' })
  fireEvent.change(screen.getByLabelText('短剧'), { target: { value: '1' } })
  await advance()
  expect(screen.getByText(/只在小剧场内摆拍/)).toBeTruthy()
  expect(screen.getByText(/通用姿势/)).toBeTruthy()
  expect(active.size).toBe(0)
  view.rerender(stage(false, pets.slice(1)))
  expect(screen.getByText(/演出已停止/)).toBeTruthy()
  expect(screen.queryByRole('button', { name: '开始演出' })).toBeNull()
})

it('offers a static dialogue and makes no media requests when reduced', () => {
  render(stage(true))
  expect(screen.getByText('我来拆开看看')).toBeTruthy()
  expect(screen.queryByText('开始演出')).toBeNull()
  expect(api.invoke).not.toHaveBeenCalled()
})

it('swaps stage roles only when both exact opposite clips exist and never mutates the roster', async () => {
  const pets = pair()
  pets[0]!.packId = 'open'
  pets[1]!.packId = 'give'
  const host = api.invoke.getMockImplementation()!
  api.invoke.mockImplementation((command, args) => {
    if (command === 'resolve_pack_action' && 'duet:' + args.packId !== args.action) {
      return Promise.resolve({ resolvedAction: 'idle', candidates: [] })
    }
    return host(command, args)
  })
  render(stage(false, pets))
  await advance()
  expect(screen.getByText(/已按素材交换站位/)).toBeTruthy()
  expect(screen.getByText('星星 · 递包裹')).toBeTruthy()
  expect(screen.getByText('小白 · 拆礼物')).toBeTruthy()
  expect(pets.map(p => p.packId)).toEqual(['open', 'give'])
})

it('respects an explicit 2D preference on a mixed pack with a default model', async () => {
  const pets = pair()
  for (const pet of pets) pet.modelSettings = { packId: 'same', mode: '2d' }
  const host = api.invoke.getMockImplementation()!
  api.invoke.mockImplementation(async (command, args) => {
    const data = await host(command, args)
    return command === 'resolve_pack_action' ? { ...data, preferred: '3d', model: {} } : data
  })
  render(stage(false, pets))
  await advance()
  expect(painted).toEqual([[100, 0], [200, 0]])
  expect(api.invoke).not.toHaveBeenCalledWith('read_pack_model', expect.anything())
})

it('swaps same-pack actors by their local bindings and keeps cuts and release/catch frames separate', async () => {
  const pets = pair()
  const host = api.invoke.getMockImplementation()!
  api.invoke.mockImplementation(async (command, args) => {
    if (command !== 'resolve_pack_action') return host(command, args)
    const give = args.action === 'duet:give'
    if (give !== (args.petId === pets[1]!.id)) return { resolvedAction: 'core:idle', candidates: [] }
    return { requestedAction: args.action, resolvedAction: args.action, catalogRevision: 12, regions: [],
      candidates: [{ ...sheet(4, 18), cut: { firstFrame: give ? 6 : 12, lastFrame: give ? 11 : 17,
        mode: 'once', markers: [{ id: give ? 'release' : 'catch', atMs: give ? 750 : 1250, x: .45, y: .67 }] } }] }
  })
  render(stage(false, pets))
  await advance()
  expect(screen.getByText(/已按素材交换站位/)).toBeTruthy()
  expect(screen.getByText('单独校准交接接点')).toBeTruthy()
  expect(painted).toEqual([[401, 0], [402, 0]])
  expect((screen.getByLabelText('星星入场') as HTMLInputElement).min).toBe('7')
  expect((screen.getByLabelText('星星收尾') as HTMLInputElement).max).toBe('12')
  fireEvent.click(screen.getByText('看交接帧'))
  await advance()
  expect(painted.slice(-2)).toEqual([[401, 30], [402, 30]])
  const ordered = await casting([pets[0]!, pets[1]!], stories[0]!, new AbortController().signal, true)
  expect(ordered.plans).toBeUndefined()
  expect(ordered.reverse).toBe(false)
})

it('accepts a mixed calibrated handoff only with an exact model clip and a usable bone', async () => {
  const pets = pair()
  let joint = true
  api.invoke.mockImplementation(async (_, { action }) => {
    const info = { requestedAction: action, resolvedAction: action, catalogRevision: 12, regions: [] }
    return action === 'duet:give' ? { ...info, resolvedAction: 'core:idle', preferred: '3d', candidates: [sheet(0, 6)],
      model: { type: 'vrm', animations: [{ duration: 1, name: 'give' }] },
      modelBinding: { packId: 'same', revision: 'm1', slots: [{ action, clips: [{
        index: 0, weight: 1, cut: { mode: 'once', markers: [{ id: 'release', atMs: 250,
          ...(joint && { bone: 'leftHand' }) }] },
      }] }] } } : { ...info, candidates: [{ ...sheet(2, 12), cut: {
        mode: 'once', markers: [{ id: 'catch', atMs: 500, x: .2, y: .3 }],
      } }] }
  })
  const run = () => casting([pets[0]!, pets[1]!], stories[0]!, new AbortController().signal, true)
  const result = await run()
  expect(result.calibration?.sourceId).toBe('builtin')
  expect(result.plans).toBeUndefined()
  joint = false
  expect((await run()).calibration).toBeUndefined()
})
