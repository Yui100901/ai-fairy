// @vitest-environment jsdom
import { testPng } from './pngFixture'
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { drawActorFrame } from './actorFrame'
import { Fairy, WardrobeFrame } from './Fairy'
import type { Plan } from './pack'
import { getFrame } from './frame'
import { autoView, framingFailure, invisibleModelFrame } from './model3d'
import { finishDiagnostics, startDiagnostics } from './diagnostics'
import * as video from './video'

const openScene = vi.hoisted(() => vi.fn())
const invoke = vi.hoisted(() => vi.fn())
vi.mock('./three', () => ({ openScene }))
vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => true, invoke }))
vi.mock('./drawFairy', () => ({ drawFairy: vi.fn() }))

const model = { type: 'glb', assetId: 0, view: autoView, clips: {}, expressions: [], animations: [] }
const base = { model, regions: [], candidates: [], posterAvailable: false }
const input = { target: 'preview', appearance: 'codex', packId: 'p', size: 150, pose: 'idle' } as const
const flat = { assetId: 1, kind: 'still', hasAudio: false }
function scene(animated = false) {
  let live = true
  return {
    animated, update: vi.fn(), draw: vi.fn(() => document.createElement('canvas')),
    dispose: vi.fn(() => { live = false }),
    stats: () => ({ scenes: +live, contexts: +live, geometries: +live, textures: 0, animations: 0,
      clocks: 0, estimatedBytes: live ? 512 : 0, cachedBytes: 0 }),
  }
}
const run = (time = 0) => act(async () => { await vi.advanceTimersByTimeAsync(time); await vi.dynamicImportSettled() })
beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('CanvasRenderingContext2D', class {})
  vi.stubGlobal('createImageBitmap', async () => ({ width: 8, height: 8, close() {} }))
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    drawImage: vi.fn(), clearRect: vi.fn(),
  } as unknown as CanvasRenderingContext2D)
  invoke.mockImplementation(async (cmd, { packId }) => {
    if (cmd === 'resolve_pack_action') {
      if (packId === 'cover') return { ...base, posterAvailable: true }
      if (packId === 'both') return { ...base, candidates: [flat], preferred: '3d' }
      return base
    }
    if (cmd === 'read_pack_model') return new ArrayBuffer(16)
    if (cmd === 'read_pack_still') return testPng('image')
    throw Error('unexpected call')
  })
})
afterEach(() => {
  cleanup()
  finishDiagnostics()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  openScene.mockReset()
  invoke.mockReset()
})
const reads = () => invoke.mock.calls.filter(([name]) => name === 'read_pack_model')

function alphaScene(animated: boolean) {
  const instance = { ...scene(animated), checkAlpha: true }
  openScene.mockResolvedValue(instance)
  const read = vi.fn(() => ({ width: 1, height: 1, data: new Uint8ClampedArray(4) }))
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    drawImage: vi.fn(), clearRect: vi.fn(), getImageData: read,
  } as unknown as CanvasRenderingContext2D)
  return { instance, read }
}

it.each(['both', 'p'])('never publishes a transparent texture before the actual fallback for %s', async packId => {
  const { instance, read } = alphaScene(false)
  const notice = vi.fn()
  const view = render(<Fairy {...input} packId={packId} onNotice={notice} />)
  const canvas = view.container.querySelector('canvas')!
  const scenes: boolean[] = []
  canvas.addEventListener('fairy-frame-ready', () => {
    const frame = getFrame(canvas)
    if (frame) scenes.push(!!frame.spatial)
  })
  await run()
  expect(instance.dispose).toHaveBeenCalledOnce()
  expect(scenes).toEqual([false])
  expect(notice.mock.calls.at(-1)![0]).toContain('首帧不可见')
  expect(reads()).toHaveLength(1)
  expect(read).toHaveBeenCalledOnce()
  expect(invoke.mock.calls.some(([cmd]) => cmd === 'read_pack_still')).toBe(packId === 'both')
})

it('identifies the model loading notice before publishing a portrait', async () => {
  openScene.mockResolvedValue(scene())
  const notice = vi.fn()
  const paint = vi.fn()
  render(<Fairy {...input} target="portrait" onNotice={notice} onPaint={paint} />)
  await run()
  expect(notice).toHaveBeenCalledWith(expect.any(String), 'loading')
  expect(notice.mock.invocationCallOrder[0]).toBeLessThan(paint.mock.invocationCallOrder[0]!)
})

it('allows a transparent lead-in and shares the first nonzero alpha sample without polling later frames', async () => {
  const { instance, read } = alphaScene(true)
  const view = render(<Fairy {...input} />)
  const canvas = view.container.querySelector('canvas')!
  await run()
  expect(getFrame(canvas)).toBeNull()
  read.mockReturnValueOnce({ width: 1, height: 1, data: new Uint8ClampedArray([0, 0, 0, 20]) })
  await run(90)
  const first = getFrame(canvas)!
  expect(first.spatial).toBeDefined()
  expect(first.alphaAt(.5, .5)).toBe(20)
  expect(first.rect.width).toBe(0) // Visible, below the threshold for touch.
  await run(800)
  expect(read).toHaveBeenCalledTimes(2)
  expect(instance.draw.mock.calls.length).toBeGreaterThan(3)
  expect(instance.dispose).not.toHaveBeenCalled()
})

it('invalidates a previously visible static model when a new view leaves only transparent texels', async () => {
  const { instance, read } = alphaScene(false)
  read.mockReturnValueOnce({ width: 1, height: 1, data: new Uint8ClampedArray([0, 0, 0, 255]) })
  const view = render(<Fairy {...input} packId="both" />)
  const canvas = view.container.querySelector('canvas')!
  await run()
  const previous = getFrame(canvas)!
  expect(previous.spatial).toBeDefined()
  view.rerender(<Fairy {...input} packId="both"
    modelSettings={{ packId: 'both', view: { ...autoView, x: 1 } }} />)
  await run()
  expect(previous.alphaAt(.5, .5)).toBe(0)
  expect(instance.dispose).toHaveBeenCalledOnce()
  expect(getFrame(canvas)?.spatial).toBeUndefined()
  expect(reads()).toHaveLength(1)
})

it('bounds a permanently transparent animated opening on its existing clock', async () => {
  const { instance, read } = alphaScene(true)
  const view = render(<Fairy {...input} packId="both" />)
  await run()
  expect(getFrame(view.container.querySelector('canvas')!)).toBeNull()
  await run(2000)
  expect(instance.dispose).toHaveBeenCalledOnce()
  expect(read).toHaveBeenCalledTimes(3)
  expect(instance.draw).toHaveBeenCalledTimes(3)
  expect(reads()).toHaveLength(1)
})

it('passes the model revision, seeks without restarting and retires the previous round on replay', async () => {
  const one = { ...scene(true), seek: vi.fn() }
  const two = { ...scene(true), seek: vi.fn() }
  openScene.mockResolvedValueOnce(one).mockResolvedValueOnce(two)
  const plan: Plan = {
    ...base, model: { ...model, type: 'glb', animations: [{ name: '', duration: 1 }] },
    requestedAction: 'picnic:bite', resolvedAction: 'core:idle', idleStillId: null,
    modelBinding: { revision: 'model-v1', packId: 'p', slots: [{ action: 'picnic:bite', clips: [
      { index: 0, weight: 1, cut: { mode: 'hold', markers: [], inMs: 100, outMs: 800 } },
    ] }] },
  }
  const sample = (round: number, elapsedMs: number) =>
    <WardrobeFrame packId="p" size={140} plan={plan} round={round} action="picnic:bite" modelSample={{ elapsedMs }} />
  const view = render(sample(1, 123))
  await run()
  expect(reads()).toEqual([['read_pack_model', { packId: 'p', assetId: 0, revision: 'model-v1' }]])
  expect(one.seek).toHaveBeenCalledWith({ elapsedMs: 123 })
  view.rerender(sample(1, 450))
  await run(2000)
  expect(one.seek).toHaveBeenCalledTimes(2)
  expect(one.seek).toHaveBeenLastCalledWith({ elapsedMs: 450 })
  expect(one.dispose).not.toHaveBeenCalled()
  view.rerender(sample(2, 0))
  await run()
  expect(one.dispose).toHaveBeenCalledOnce()
  expect(two.seek).toHaveBeenCalledWith({ elapsedMs: 0 })
  view.unmount()
  expect(two.dispose).toHaveBeenCalledOnce()
  expect(vi.getTimerCount()).toBe(0)
})

it('loads only the selected model and keeps a still scene through resize, action and view changes', async () => {
  const instance = scene()
  openScene.mockResolvedValue(instance)
  const view = render(<Fairy {...input} packId="both" modelSettings={{ packId: 'both', mode: '2d' }} />)
  await run()
  expect(openScene).not.toHaveBeenCalled()
  expect(reads()).toEqual([])
  view.rerender(<div className="fairy-stage"><Fairy {...input} /></div>)
  await run()
  expect(instance.draw).toHaveBeenCalledOnce()
  startDiagnostics()
  await run(10000)
  expect(finishDiagnostics()[0]).toMatchObject({ frames: 0, scenes: 1, contexts: 1 })
  view.rerender(<div className="fairy-stage"><Fairy {...input} size={200} action="touched"
    modelSettings={{ packId: 'p', view: { ...autoView, yaw: 90 } }} /></div>)
  await run()
  expect(instance.update).toHaveBeenLastCalledWith('touched', expect.objectContaining({ packId: 'p' }), false)
  expect(instance.draw).toHaveBeenCalledTimes(2)
  expect(reads()).toEqual([['read_pack_model', { packId: 'p', assetId: 0 }]])
  view.unmount()
  expect(instance.dispose).toHaveBeenCalledOnce()
})

it.each([framingFailure, invisibleModelFrame])('retries a failed projection after changing only the view (%s)', async reason => {
  const instance = scene()
  openScene.mockRejectedValueOnce(new Error(reason)).mockResolvedValue(instance)
  const show = (yaw: number) => <Fairy {...input} packId="both"
    modelSettings={{ packId: 'both', view: { ...autoView, yaw } }} />
  const view = render(show(90))
  await run()
  const canvas = view.container.querySelector('canvas')!
  expect(openScene.mock.calls[0]![4]()).toEqual({ packId: 'both', view: { ...autoView, yaw: 90 } })
  expect(canvas.title).toBe(reason + '已使用二维形象。')
  view.rerender(show(90))
  await run()
  expect(openScene).toHaveBeenCalledOnce()
  view.rerender(show(0))
  await run()
  expect(openScene).toHaveBeenCalledTimes(2)
  expect(instance.draw).toHaveBeenCalledOnce()
  expect(canvas.title).not.toContain(reason)
})

it('retires a live scene that became edge-on and recovers when returning to the author view', async () => {
  const first = scene()
  const restored = scene()
  openScene.mockResolvedValueOnce(first).mockResolvedValueOnce(restored)
  const view = render(<Fairy {...input} packId="both" />)
  await run()
  first.update.mockImplementationOnce(() => { throw new Error(framingFailure) })
  view.rerender(<Fairy {...input} packId="both"
    modelSettings={{ packId: 'both', view: { ...autoView, yaw: 90 } }} />)
  await run()
  expect(first.dispose).toHaveBeenCalledOnce()
  expect(first.draw).toHaveBeenCalledOnce()
  expect(view.container.querySelector('canvas')!.title).toBe(framingFailure + '已使用二维形象。')
  view.rerender(<Fairy {...input} packId="both" />)
  await run()
  expect(restored.draw).toHaveBeenCalledOnce()
})

it('queries only live published opaque model pixels, and never scans empty bindings', async () => {
  const pick = vi.fn()
  openScene.mockResolvedValue({ ...scene(), spatial: { pick } })
  const read = vi.fn(() => ({ width: 2, height: 1, data: new Uint8ClampedArray([0, 0, 0, 255, 0, 0, 0, 0]) }))
  vi.mocked(HTMLCanvasElement.prototype.getContext).mockReturnValue({
    drawImage: vi.fn(), clearRect: vi.fn(), getImageData: read,
  } as unknown as CanvasRenderingContext2D)
  const zone = { id: '1', partId: 'head', target: 'bone:head', priority: 10, base: 'head' as const,
    accepts: ['touch' as const] }
  const view = render(<Fairy {...input} />)
  await run()
  const canvas = view.container.querySelector('canvas')!
  const first = getFrame(canvas)!.spatial!
  first.pick(.2, .5, [])
  expect(read).not.toHaveBeenCalled()
  first.pick(.7, .5, [zone])
  first.pick(.2, .5, [zone])
  expect(pick).toHaveBeenCalledExactlyOnceWith(.2, .5, [zone])
  view.rerender(<Fairy {...input} size={200} />)
  await run()
  const next = getFrame(canvas)!.spatial!
  expect(next).not.toBe(first)
  first.pick(.2, .5, [zone])
  view.unmount()
  next.pick(.2, .5, [zone])
  expect(pick).toHaveBeenCalledTimes(1)
})

it('shares input but not poses or clocks, and retires both targets during hidden 5+10 seconds', async () => {
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  const one = scene(true), two = scene(true)
  openScene.mockResolvedValueOnce(one).mockResolvedValueOnce(two).mockImplementation(async () => scene(true))
  const view = render(<><Fairy {...input} /><Fairy {...input} target="other" action="playing" /></>)
  await run()
  expect(reads()).toHaveLength(1)
  expect(one.update.mock.calls[0]![0]).toBe('idle')
  expect(two.update.mock.calls[0]![0]).toBe('playing')
  hidden.mockReturnValue(true)
  document.dispatchEvent(new Event('visibilitychange'))
  await run(5000)
  expect([one.dispose.mock.calls.length, two.dispose.mock.calls.length]).toEqual([1, 1])
  await run(10000)
  expect([one.draw.mock.calls.length, two.draw.mock.calls.length]).toEqual([1, 1])
  hidden.mockReturnValue(false)
  document.dispatchEvent(new Event('visibilitychange'))
  await run()
  expect(vi.getTimerCount()).toBe(2)
  view.unmount()
  expect(vi.getTimerCount()).toBe(0)
})

it.each(['both', 'cover', 'p'])('invalidates a lost frame, uses a bounded fallback and retries explicitly for %s', async packId => {
  const instance = scene(true)
  openScene.mockResolvedValueOnce(instance).mockRejectedValue(new Error('当前环境没有 WebGL 2'))
  const notice = vi.fn()
  const view = render(<Fairy {...input} packId={packId} onNotice={notice} />)
  await run()
  const canvas = view.container.querySelector('canvas')!
  const before = getFrame(canvas)
  const lost = openScene.mock.calls[0]![2]
  lost('上下文已丢失。')
  lost('重复通知')
  await run()
  expect(instance.dispose).toHaveBeenCalledOnce()
  expect(getFrame(canvas)).toBeTruthy()
  expect(getFrame(canvas)).not.toBe(before)
  expect(notice.mock.calls.at(-1)![0]).toContain('上下文已丢失')
  view.rerender(<Fairy {...input} packId={packId} action="happy" onNotice={notice}
    modelSettings={{ packId, view: { ...autoView, yaw: 20 } }} />)
  await run()
  expect(openScene).toHaveBeenCalledOnce()
  view.rerender(<Fairy {...input} packId={packId} revision={1} onNotice={notice} />)
  await run()
  expect(openScene).toHaveBeenCalledTimes(2)
  expect(notice.mock.calls.at(-1)![0]).toContain('WebGL')
})

it.each([
  { available: 1, reads: [1], result: '已使用二维形象。' },
  { available: null, reads: [1, null], result: '已使用静态封面。' },
  { available: undefined, reads: [1, null], result: '无法读取静态图，已显示内置形象。' },
])('reports the actual mixed pack fallback: $result', async ({ available, reads, result }) => {
  const reason = '当前环境没有 WebGL 2。'
  openScene.mockRejectedValue(new Error(reason))
  const stills: (number | null)[] = []
  invoke.mockImplementation(async (cmd, { assetId }) => {
    if (cmd === 'resolve_pack_action') return {
      ...base, preferred: '3d', candidates: [flat], idleStillId: 1, posterAvailable: true,
    }
    if (cmd === 'read_pack_model') return new ArrayBuffer(16)
    if (cmd !== 'read_pack_still') throw Error('unexpected call')
    stills.push(assetId)
    if (assetId !== available) throw Error('unreadable')
    return testPng('image')
  })
  const notice = vi.fn()
  const view = render(<Fairy {...input} onNotice={notice} />)
  await run()
  expect(stills).toEqual(reads)
  const canvas = view.container.querySelector('canvas')!
  expect(canvas.title).toBe(available === undefined ? result : reason + result)
  if (available !== 1) expect(notice).not.toHaveBeenCalledWith(expect.stringContaining('已使用二维形象'))
})

it.each([false, true])('only announces a video fallback after its first frame (poster: %s)', async posterAvailable => {
  const reason = '当前环境没有 WebGL 2。'
  openScene.mockRejectedValue(new Error(reason))
  invoke.mockResolvedValueOnce({
    ...base, preferred: '3d', candidates: [{ ...flat, kind: 'video', hasPoster: false }], posterAvailable,
  })
  const play = vi.spyOn(video, 'playVideo').mockReturnValue(() => {})
  const view = render(<Fairy {...input} />)
  await run()
  const canvas = view.container.querySelector('canvas')!
  const preview = posterAvailable ? '已使用静态封面。' : ''
  expect(canvas.title).toBe(reason + preview + '正在检查视频首帧和透明背景…')
  const playback = play.mock.calls[0]![0]
  act(() => playback.paint(document.createElement('canvas')))
  expect(canvas.title).toBe(reason + '已使用二维形象。')
  act(() => playback.ready(document.createElement('video')))
  expect(canvas.title).toContain(reason + '已使用二维形象。')
})

it('drops a late scene on unmount without publishing a frame', async () => {
  const late = scene()
  const frame = vi.fn()
  let ready!: (s: typeof late) => void
  openScene.mockImplementation(() => new Promise(resolve => { ready = resolve }))
  const view = render(<Fairy {...input} onPaint={frame} />)
  await run()
  view.unmount()
  ready(late)
  await run()
  expect(late.dispose).toHaveBeenCalledOnce()
  expect(frame).not.toHaveBeenCalled()
})

it('releases covered room players for the workbench, then restores the two previous targets', async () => {
  const { CoveredPreviews } = await import('./previewVisibility')
  const opened: ReturnType<typeof scene>[] = []
  openScene.mockImplementation(async () => {
    const item = scene(true)
    opened.push(item)
    return item
  })
  const room = (modal: boolean) => <>
    <CoveredPreviews.Provider value={modal}>
      <Fairy {...input} target="home" instanceId="a" />
      <Fairy {...input} target="home" instanceId="b" />
    </CoveredPreviews.Provider>
    {modal && <Fairy {...input} target="work/one" />}
  </>
  const view = render(room(false))
  await run()
  expect(opened).toHaveLength(2)
  for (let i = 0; i < 4; i++) {
    view.rerender(room(true))
    await run()
    expect(opened.filter(item => item.stats().contexts)).toHaveLength(1)
    view.rerender(room(false))
    await run()
    expect(opened.filter(item => item.stats().contexts)).toHaveLength(2)
  }
  expect(reads()).toHaveLength(9)
  view.unmount()
  for (const item of opened) expect(item.dispose).toHaveBeenCalledOnce()
})

it('uses static chat thumbnails with and without a poster, without any live models', async () => {
  const view = render(<>
    <Fairy {...input} target="chat" instanceId="a" />
    <Fairy {...input} target="chat" instanceId="b" packId="cover" />
  </>)
  await run()
  expect(invoke).toHaveBeenCalledWith('read_pack_still', { packId: 'cover', assetId: null })
  expect(reads()).toEqual([])
  expect(openScene).not.toHaveBeenCalled()
  view.unmount()
})

it('repaints a still VRM only for changed gaze and never restarts its player', async () => {
  const instance = scene()
  openScene.mockResolvedValue(instance)
  invoke.mockImplementation(async cmd => cmd === 'resolve_pack_action'
    ? { ...base, model: { ...model, type: 'vrm' } } : new ArrayBuffer(16))
  const pet = (x?: number) => <Fairy {...input} purpose="desktop" gaze={x === undefined ? undefined : { x, y: 0 }} />
  const view = render(pet())
  await run()
  view.rerender(pet(.5))
  expect(instance.draw).toHaveBeenLastCalledWith(150, 0, true, { x: .5, y: 0 })
  view.rerender(pet(.5))
  await run(2000)
  expect(instance.draw).toHaveBeenCalledTimes(2)
  view.rerender(pet())
  expect(instance.draw).toHaveBeenCalledTimes(3)
  expect(instance.draw).toHaveBeenLastCalledWith(150, 0, true, undefined)
  expect(reads()).toHaveLength(1)
  expect(instance.update).toHaveBeenCalledOnce()
})

it.each(['2d', 'glb', 'vrm', 'mixed'])('copies only a completed %s role surface to the transparent photo sheet', async type => {
  const instance = scene()
  openScene.mockResolvedValue(instance)
  invoke.mockImplementation(async cmd => {
    if (cmd === 'resolve_pack_action') return {
      ...base, preferred: '3d', candidates: type === 'mixed' || type === '2d' ? [flat] : [],
      model: type === '2d' ? undefined : { ...model, type: type === 'vrm' ? 'vrm' : 'glb' },
    }
    if (cmd === 'read_pack_model') return new ArrayBuffer(16)
    if (cmd === 'read_pack_still') return testPng('image')
    throw Error('unexpected resource')
  })
  const drawImage = vi.fn()
  const copy = (canvas: HTMLCanvasElement) =>
    drawActorFrame({ drawImage } as unknown as CanvasRenderingContext2D, canvas, 0, 0, 256, 256)
  const view = render(<div style={{ background: 'red' }}>
    <b>工作标记 · 不应进入照片</b>
    <Fairy {...input} target="portrait" onPaint={copy} />
    <canvas data-overlay="chat" />
  </div>)
  await run()
  const actor = view.container.querySelector('canvas')!
  expect(drawImage).toHaveBeenCalledExactlyOnceWith(actor, 0, 0, 256, 256)
  expect(openScene).toHaveBeenCalledTimes(type === '2d' ? 0 : 1)
  view.unmount()
  expect(() => copy(actor)).toThrow('失效')
  if (type !== '2d') expect(instance.dispose).toHaveBeenCalledOnce()
})

it('records the actual static substitute for a missing interaction and clears it on the next action', async () => {
  invoke.mockResolvedValueOnce({
    regions: [], candidates: [flat], posterAvailable: false, requestedAction: 'interaction:land-soft',
    resolvedAction: 'core:happy', reason: '未提供专用素材',
  })
  const view = render(<Fairy {...input} action="interaction:land-soft" sourceId="builtin" />)
  await run()
  const canvas = view.container.querySelector('canvas')!
  expect(getFrame(canvas)?.interaction).toEqual({
    request: 'interaction:land-soft', selected: 'core:happy', media: '静态图', reason: '未提供专用素材',
  })
  view.rerender(<Fairy {...input} packId={null} action="idle" />)
  await run()
  expect(getFrame(canvas)?.interaction).toBeUndefined()
})

it('switches a live model to its pet-specific wave and retires that take before idle', async () => {
  const ordinary = scene(), wave = { ...scene(true), seek: vi.fn() }, restored = scene()
  openScene.mockResolvedValueOnce(ordinary).mockResolvedValueOnce(wave).mockResolvedValueOnce(restored)
  const host = invoke.getMockImplementation()!
  invoke.mockImplementation(async (cmd, args) => {
    if (cmd !== 'resolve_pack_action' || args.action !== 'duet:wave') return host(cmd, args)
    return { ...base, requestedAction: 'duet:wave', resolvedAction: 'core:idle', preferred: '3d',
      model: { ...model, type: 'vrm', animations: [{ duration: 2, name: 'wave' }] },
      modelBinding: { packId: 'p', revision: 'wave-2', slots: [{ action: 'duet:wave', clips: [
        { index: 0, weight: 1, cut: { mode: 'hold', markers: [], inMs: 500, outMs: 900 } },
      ] }] } }
  })
  const display = (action: string) => <Fairy {...input} purpose="desktop" instanceId="codex" action={action} />
  const view = render(display('idle'))
  await run()
  view.rerender(display('duet-wave'))
  await run()
  expect(ordinary.dispose).toHaveBeenCalledOnce()
  expect(wave.update).toHaveBeenCalledWith('idle', undefined, false, expect.objectContaining({
    action: 'duet:wave', revision: 'wave-2',
  }))
  expect(wave.seek).toHaveBeenCalled()
  view.rerender(display('idle'))
  await run()
  expect(wave.dispose).toHaveBeenCalledOnce()
  expect(restored.update).toHaveBeenCalledWith('idle', undefined, false)
})

it.each(['once', 'hold'] as const)('publishes the actual final 3D pose and hand contacts for a short %s clip', async mode => {
  const action = 'interaction:ledge-hang'
  const markers = [
    { id: 'left-hand', bone: 'leftHand', atMs: 0 },
    { id: 'right-hand', bone: 'rightHand', atMs: 1 },
  ]
  const actor = { ...scene(true), seek: vi.fn(), project: (key: string) =>
    ({ x: key === 'bone:leftHand' ? .2 : .8, y: .25 }) }
  openScene.mockResolvedValue(actor)
  const host = invoke.getMockImplementation()!
  invoke.mockImplementation((cmd, args) => cmd !== 'resolve_pack_action' ? host(cmd, args) : {
    ...base, requestedAction: action, resolvedAction: action, preferred: '3d',
    model: { ...model, type: 'vrm', animations: [{ duration: 1, name: 'hang' }] },
    modelBinding: { packId: 'p', revision: 'hang-1', slots: [{ action, clips: [
      { index: 0, weight: 1, cut: { mode, markers, outMs: 70 } },
    ] }] },
  })
  const view = render(<Fairy {...input} purpose="desktop" action={action} sourceId="builtin" />)
  const canvas = view.container.querySelector('canvas')!
  const ready = vi.fn()
  canvas.addEventListener('fairy-frame-ready', ready)
  await run()
  expect(getFrame(canvas)?.interaction).toMatchObject({ selected: action, markers, media: '三维动画' })
  expect(ready).toHaveBeenCalledOnce()
  await run(120)
  const final = getFrame(canvas)!
  if (mode === 'once') {
    expect(actor.update).toHaveBeenLastCalledWith('idle', undefined, true)
    expect(final.interaction).toEqual({ request: action, selected: 'core:idle', media: '三维静态姿态', reason: '动作播放完毕' })
    expect(final.fallback).toBe('待机')
    // A 70 ms action completes inside the ordinary 250 ms status throttle.
    expect(ready).toHaveBeenCalledTimes(2)
  } else {
    expect(final.interaction).toMatchObject({ selected: action, markers })
    expect(final.fallback).toBeUndefined()
  }
  await run(500)
  expect(getFrame(canvas)).toBe(final)
  expect(reads()).toHaveLength(1)
})
