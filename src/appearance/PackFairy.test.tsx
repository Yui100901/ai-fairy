// @vitest-environment jsdom
import { testPng } from './pngFixture'
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { drawFairy } from './drawFairy'
import { Fairy } from './Fairy'
import { resolveAction, type Plan } from './pack'
import { packAdapter } from './packAdapter'
import { RenderSurface } from './RenderSurface'
import { getFrame } from './frame'

vi.mock('./drawFairy', () => ({ drawFairy: vi.fn() }))
const invoke = vi.hoisted(() => vi.fn())
vi.mock('@tauri-apps/api/core', () => ({ invoke, isTauri: () => true }))

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

it('keeps the legacy action request and sends only declared drawing fields', async () => {
  await resolveAction('demo', 'idle')
  const source = { petId: 'codex', sourceId: 'builtin', localPose: 'goodnight-left',
    action: 'ignored', packId: 'other', extra: 'ignored' }
  await resolveAction('demo', 'interaction:goodnight', source)
  // Tauri serializes the object and omits absent optional fields.
  expect(JSON.parse(JSON.stringify(invoke.mock.calls))).toEqual([
    ['resolve_pack_action', { packId: 'demo', action: 'idle' }],
    ['resolve_pack_action', { packId: 'demo', action: 'interaction:goodnight',
      petId: 'codex', sourceId: 'builtin', localPose: 'goodnight-left' }],
  ])
})

const advance = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
const regions = [{ id: 'head', x: .2, y: 0, width: .5, height: .3 }]

function setup(total = 13, reduced = false) {
  vi.useFakeTimers()
  const rule = Object.assign(new EventTarget(), { matches: reduced })
  vi.stubGlobal('matchMedia', () => rule)
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  let intersect!: (visible: boolean) => void
  vi.stubGlobal('IntersectionObserver', class {
    constructor(cb: (entries: { isIntersecting: boolean }[]) => void) {
      intersect = visible => cb([{ isIntersecting: visible }])
    }
    observe() {}
    disconnect() {}
  })
  const paint = vi.fn()
  const released: number[] = []
  const reads: number[] = []
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    drawImage: paint, clearRect: vi.fn(),
  } as unknown as CanvasRenderingContext2D)
  let sequence = 0
  vi.stubGlobal('createImageBitmap', vi.fn(async () => {
    const n = sequence++
    const cells = rule.matches ? 1 : Math.min(6, total - (n * 6) % total)
    return { width: cells * 20, height: 10, close: () => released.push(n) }
  }))
  invoke.mockImplementation(async (command: string, options: {index: number; assetId: number}) => {
    if (command === 'resolve_pack_action') return {
      resolvedAction: 'playing', regions, posterAvailable: false, idleStillId: 1,
      candidates: [{ assetId: 3, kind: 'strip', frameCount: total, fps: 10, perStrip: 6,
        hasAudio: true, hasPoster: false }],
    }
    if (options.assetId !== 3) throw new Error('wrong asset')
    if (command === 'read_pack_still') return testPng('static')
    if (command !== 'read_pack_strip') throw new Error('unexpected command')
    reads.push(options.index)
    return testPng('strip', Math.min(6, total - options.index * 6))
  })
  const view = render(<Fairy target="test" packId="demo" appearance="codex" pose="idle" action="playing" size={100} />)
  return {
    view, paint, reads, released, rule, intersect,
    hide(value: boolean) {
      hidden.mockReturnValue(value)
      document.dispatchEvent(new Event('visibilitychange'))
    },
  }
}

it('renders at the declared fps, streams two strips at most and skips padded cells', async () => {
  const { view, paint, reads, released } = setup()
  await advance()
  const canvas = view.container.querySelector('canvas')!
  expect(invoke).toHaveBeenCalledWith('resolve_pack_action', { packId: 'demo', action: 'playing' })
  expect(invoke).toHaveBeenCalledWith('read_pack_strip', { packId: 'demo', assetId: 3, index: 0 })
  expect(invoke).not.toHaveBeenCalledWith('read_pack_media', expect.anything())
  expect(JSON.parse(canvas.dataset.regions!)).toEqual(regions)
  expect(canvas.dataset.aspect).toBe('2')
  expect(reads).toEqual([0, 1])
  expect(paint).toHaveBeenCalledOnce()
  await advance(599)
  expect(paint).toHaveBeenCalledTimes(6)
  expect(paint.mock.calls[5]?.slice(1)).toEqual([100, 0, 20, 10, 0, 25, 100, 50])
  expect(released).toEqual([])
  await advance(1)
  expect(reads).toEqual([0, 1, 2])
  expect(released).toEqual([0])
  await advance(600)
  expect(paint).toHaveBeenCalledTimes(13)
  expect(reads).toEqual([0, 1, 2, 0])
  expect(released).toEqual([0, 1])
  view.unmount()
  await advance(5000)
  expect(released).toEqual([0, 1, 2, 3])
  expect(paint).toHaveBeenCalledTimes(13)
})

it('reuses two strips for short loops and releases both while hidden', async () => {
  const { paint, reads, released, hide, intersect } = setup(12)
  await advance(2600)
  expect(paint).toHaveBeenCalledTimes(27)
  expect(reads).toEqual([0, 1])
  hide(true)
  await advance(5000)
  expect(paint).toHaveBeenCalledTimes(27)
  expect(released.sort()).toEqual([0, 1])
  intersect(false)
  hide(false)
  await advance(100)
  expect(reads).toEqual([0, 1])
  intersect(true)
  await advance()
  expect(reads).toEqual([0, 1, 0, 1])
  expect(paint).toHaveBeenCalledTimes(28)
})

it('shows one still for reduced motion and resumes after the preference changes', async () => {
  const { paint, reads, rule, released } = setup(12, true)
  await advance(5000)
  expect(paint).toHaveBeenCalledOnce()
  expect(released).toEqual([0])
  expect(reads).toEqual([])
  expect(invoke).toHaveBeenLastCalledWith('read_pack_still', { packId: 'demo', assetId: 3 })
  rule.matches = false
  rule.dispatchEvent(new Event('change'))
  await advance(500)
  expect(paint).toHaveBeenCalledTimes(7)
})

it('stops polling on a missing strip and shows the approved first frame', async () => {
  const { paint, reads } = setup(13)
  const original = invoke.getMockImplementation()!
  invoke.mockImplementation((command: string, options: { index?: number }) => {
    if (command === 'read_pack_strip' && options.index === 2) return Promise.reject(new Error('missing'))
    return original(command, options)
  })
  await advance(3000)
  expect(reads).toEqual([0, 1])
  expect(paint).toHaveBeenCalledTimes(13)
  expect(paint.mock.calls.at(-1)).toHaveLength(5)
})

it('A19 releases every decoded bitmap after 30 changes, hides and restores', async () => {
  const { view, paint, reads, released, hide } = setup(12)
  for (let i = 0; i < 30; i++) {
    view.rerender(<Fairy target="test" packId={'round-' + i} appearance="codex" pose="idle" size={256} />)
    await advance(350)
    hide(true)
    await advance(5000)
    const before = [paint.mock.calls.length, reads.length]
    await advance(5000)
    expect([paint.mock.calls.length, reads.length]).toEqual(before)
    expect(released.length).toBe(vi.mocked(createImageBitmap).mock.calls.length)
    expect(new Set(released).size).toBe(released.length)
    hide(false)
    await advance(100)
    expect(paint.mock.calls.length).toBeGreaterThan(before[0]!)
  }
  view.unmount()
  await advance()
  expect(released.length).toBe(vi.mocked(createImageBitmap).mock.calls.length)
  expect(vi.getTimerCount()).toBe(0)
})

it('alternates candidates per resolved slot, keeping the selection across visibility changes', async () => {
  const { view, hide } = setup(2)
  const still = { assetId: 0, kind: 'still', hasAudio: true }
  const strip = { assetId: 1, kind: 'strip', frameCount: 2, fps: 6, perStrip: 6, hasAudio: true }
  const chosen: number[] = []
  invoke.mockImplementation(async (name, args) => {
    if (name === 'resolve_pack_action') {
      const idle = args.action === 'idle'
      return { resolvedAction: idle ? 'idle' : 'happy', regions, posterAvailable: false, idleStillId: 2,
        candidates: idle ? [{ ...still, assetId: 2 }] : [still, strip] }
    }
    chosen.push(args.assetId)
    if (name === 'read_pack_still') return testPng('still')
    if (name === 'read_pack_strip') return testPng('strip', 2)
    throw new Error()
  })
  vi.spyOn(Math, 'random').mockReturnValue(0)
  const change = async (action: string, size = 100) => {
    view.rerender(<Fairy target="test" packId="mix" appearance="codex" pose="idle" action={action} size={size} />)
    await advance()
  }
  await change('happy')
  hide(true)
  hide(false)
  await advance()
  await change('idle')
  await change('touched')
  await change('touched', 120)
  await change('playing')
  expect(chosen).toEqual([0, 0, 2, 1, 1, 0])
  expect(invoke).not.toHaveBeenCalledWith('read_pack_media', expect.anything())
})

it('selects an individual weighted cut once, then restarts the same asset on a new round', async () => {
  const { view, reads, paint, released } = setup(48)
  const random = vi.spyOn(Math, 'random').mockReturnValue(.85)
  invoke.mockImplementation(async (name, args) => {
    if (name === 'resolve_pack_action') return {
      requestedAction: args.action, resolvedAction: args.action, regions: [],
      candidates: [0, 24].map((firstFrame, variant) => ({
        assetId: 3, variant, weight: 1, kind: 'strip', frameCount: 48, fps: 20, perStrip: 6,
        cut: { firstFrame, lastFrame: firstFrame + 23, mode: 'hold', markers: [] },
      })),
    }
    if (name !== 'read_pack_strip') throw new Error()
    reads.push(args.index)
    return testPng('strip', 6)
  })
  const change = async (round: number, size: number) => {
    view.rerender(<Fairy instanceId="codex" target="test" packId="picnic" appearance="codex"
      pose="idle" action="picnic:bite" round={round} size={size} />)
    await advance()
  }
  await change(1, 100)
  expect(invoke).toHaveBeenCalledWith('resolve_pack_action', {
    action: 'picnic:bite', packId: 'picnic', petId: 'codex', sourceId: undefined,
  })
  expect(reads).toEqual([4])
  await advance(300)
  expect(reads).toEqual([4, 5])
  await change(1, 128)
  expect(reads).toEqual([4, 5, 4])
  expect(random).toHaveBeenCalledOnce()
  await change(2, 128)
  await advance(3000)
  expect(reads.slice(3)).toEqual([0, 1, 2, 3])
  expect(paint.mock.calls.at(-1)?.slice(1, 3)).toEqual([100, 0])
  expect(released).toHaveLength(reads.length)
  expect(vi.getTimerCount()).toBe(0)
  view.unmount()
})

it('a canonical forced 2D request cannot launch a model, even if its last strip disappeared', async () => {
  const { view } = setup(12)
  invoke.mockImplementation(async (name, args) => {
    if (name === 'resolve_pack_action') return {
      requestedAction: args.action, resolvedAction: 'core:playing', regions: [], candidates: [],
      preferred: '3d', model: { type: 'glb', assetId: 100 }, posterAvailable: true,
    }
    if (name === 'read_pack_still') return testPng('poster')
    throw new Error()
  })
  view.rerender(<Fairy target="test" packId="mix" appearance="codex" pose="idle" action="picnic:bite"
    modelSettings={{ packId: 'mix', mode: '2d' }} size={99} />)
  await advance(100)
  expect(invoke).not.toHaveBeenCalledWith('read_pack_model', expect.anything())
  expect(invoke).toHaveBeenCalledWith('read_pack_still', { packId: 'mix', assetId: null })
})

it('discards a first bitmap that finishes decoding after a switch and closes it once', async () => {
  const { view, paint } = setup(12)
  let finish!: (bitmap: ImageBitmap) => void
  const close = vi.fn()
  vi.mocked(createImageBitmap).mockImplementationOnce(() => new Promise(done => { finish = done }))
  await advance()
  view.unmount()
  finish({ width: 120, height: 20, close } as ImageBitmap)
  await advance(1000)
  expect(paint).not.toHaveBeenCalled()
  expect(close).toHaveBeenCalledOnce()
  expect(vi.getTimerCount()).toBe(0)
})

it('ignores a late visibility callback from a replaced player after resizing', async () => {
  const { view, paint, intersect } = setup(12)
  await advance()
  view.rerender(<Fairy target="test" packId="demo" appearance="codex" pose="idle" action="playing" size={130} />)
  await advance()
  const count = paint.mock.calls.length
  intersect(false)
  await advance(250)
  expect(paint.mock.calls.length).toBeGreaterThan(count)
})

it('pins a wardrobe asset across DPR, size and visibility changes and invalidates a retired frame', async () => {
  vi.useFakeTimers()
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  vi.stubGlobal('devicePixelRatio', 1)
  const drawImage = vi.fn()
  const close = vi.fn()
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    drawImage, clearRect: vi.fn(),
  } as unknown as CanvasRenderingContext2D)
  vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 20, height: 10, close })))
  invoke.mockResolvedValue(testPng('still'))
  const registry = { pack: packAdapter }
  const plan: Plan = {
    posterAvailable: false, idleStillId: null, resolvedAction: 'idle', regions: [],
    candidates: [2, 4].map(assetId => ({
      kind: 'still', assetId, hasAudio: true, hasPoster: false, frameCount: 1, perStrip: 6, fps: 1,
    })),
  }
  const pin = (size: number) => <RenderSurface registry={registry} target="sample" purpose="wardrobe"
    appearance="codex" pose="idle" packId="demo" size={size} plan={plan} candidate={1} />
  const ui = render(pin(80))
  const canvas = ui.container.querySelector('canvas')!
  await advance()
  expect(getFrame(canvas)?.rect).toEqual({ x: 0, y: .25, width: 1, height: .5 })
  vi.stubGlobal('devicePixelRatio', 2)
  window.dispatchEvent(new Event('resize'))
  await advance()
  expect(canvas.width).toBe(160)
  ui.rerender(pin(100))
  await advance()
  expect(canvas.width).toBe(200)
  hidden.mockReturnValue(true)
  document.dispatchEvent(new Event('visibilitychange'))
  await advance(5000)
  expect(getFrame(canvas)).toBeNull()
  expect(drawImage).toHaveBeenCalledTimes(3)
  hidden.mockReturnValue(false)
  document.dispatchEvent(new Event('visibilitychange'))
  await advance()
  expect(getFrame(canvas)?.aspect).toBe(2)
  ui.unmount()
  expect(getFrame(canvas)).toBeNull()
  expect(invoke.mock.calls).toEqual(Array(4).fill(['read_pack_still', { packId: 'demo', assetId: 4 }]))
  expect(close).toHaveBeenCalledTimes(4)
  expect(vi.getTimerCount()).toBe(0)
})

it('keeps one visible target and its hit data when a missing action falls back and then recovers', async () => {
  const { view, paint } = setup(2, true)
  vi.stubGlobal('CanvasRenderingContext2D', class {})
  await advance()
  const canvas = view.container.querySelector('canvas')!
  expect(getFrame(canvas)?.regions).toEqual(regions)
  invoke.mockRejectedValueOnce(new Error('missing plan'))
  view.rerender(<Fairy target="test" packId="demo" appearance="codex" pose="happy" size={100} />)
  await advance()
  expect(drawFairy).toHaveBeenCalledOnce()
  expect(view.container.querySelectorAll('canvas')).toHaveLength(1)
  expect(canvas.style.display).toBe('block')
  expect(getFrame(canvas)?.regions).toEqual([])
  view.rerender(<Fairy target="test" packId="demo" appearance="codex" pose="idle" size={100} />)
  await advance()
  expect(view.container.querySelector('canvas')).toBe(canvas)
  expect(getFrame(canvas)?.regions).toEqual(regions)
  expect(paint).toHaveBeenCalledTimes(2)
})

it('requests only a known duet slot and resolves the normal pose on a miss', async () => {
  const { view } = setup()
  await advance()
  const resolver = invoke.getMockImplementation()!
  invoke.mockClear()
  invoke.mockImplementation(async (cmd, args) => {
    if (cmd === 'resolve_pack_action' && args.action === 'duet-snack') return {
      resolvedAction: 'duet-snack', candidates: [{ assetId: 3, kind: 'still', frameCount: 1 }], regions,
    }
    return resolver(cmd, args)
  })
  const update = (action: string) => view.rerender(<Fairy purpose="desktop" target="test" packId="demo"
    appearance="codex" pose="happy" action={action} size={100} />)
  update('duet-snack')
  await advance()
  expect(invoke).toHaveBeenCalledWith('resolve_pack_action', { packId: 'demo', action: 'duet-snack' })
  expect(invoke).not.toHaveBeenCalledWith('resolve_pack_action', { packId: 'demo', action: 'happy' })
  update('duet-rain')
  await advance()
  expect(invoke).toHaveBeenCalledWith('resolve_pack_action', { packId: 'demo', action: 'happy' })
  update('duet-unknown')
  await advance()
  expect(invoke).not.toHaveBeenCalledWith('resolve_pack_action', { packId: 'demo', action: 'duet-unknown' })
})

it('matches a linked demo variant by weighted roll without passing an asset and reports the actual still', async () => {
  vi.useFakeTimers()
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    drawImage: vi.fn(), clearRect: vi.fn(),
  } as unknown as CanvasRenderingContext2D)
  vi.stubGlobal('createImageBitmap', async () => ({ width: 24, height: 24, close() {} }))
  invoke.mockImplementation(async (command: string) => command === 'resolve_pack_action' ? {
    resolvedAction: 'playing', regions: [], candidates: [1, 2].map(assetId => ({
      assetId, weight: assetId, kind: 'still', frameCount: 1, hasAudio: false,
    })),
  } : testPng('still'))
  const pair = (roll: number) => <>
    <Fairy target="home" packId="demo" demoRoll={roll} appearance="codex" pose="happy" action="playing" size={96} />
    <Fairy target="desktop" purpose="desktop" packId="demo" demoRoll={roll} appearance="codex" pose="happy" action="playing" size={140} />
  </>
  const ui = render(pair(.85))
  await advance()
  ui.rerender(pair(.05))
  await advance()
  expect(invoke.mock.calls.filter(([cmd]) => cmd === 'read_pack_still').map(([, q]) => q.assetId)).toEqual([2, 1])
  for (const canvas of ui.container.querySelectorAll('canvas')) expect(getFrame(canvas)?.fallback).toBe('静态图')
})

it('renders the calibrated desktop handoff from the chosen local strip and freezes a scrubbed frame', async () => {
  vi.useFakeTimers()
  const drawImage = vi.fn()
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    drawImage, clearRect: vi.fn(),
  } as unknown as CanvasRenderingContext2D)
  vi.stubGlobal('createImageBitmap', async () => ({ width: 60, height: 12, close() {} }))
  invoke.mockImplementation(async (cmd: string) => {
    if (cmd === 'resolve_pack_action') return {
      resolvedAction: 'duet-give', regions: [], candidates: [3, 8].map(assetId => ({
        kind: 'strip', assetId, frameCount: 18, fps: 12, perStrip: 6, hasAudio: false, hasPoster: false,
      })),
    }
    if (cmd === 'read_pack_strip') return testPng('sample', 6)
    throw Error('unexpected command')
  })
  const show = (offset: number) => <Fairy purpose="desktop" target="desktop/1"
    packId="demo" action="duet-give" pose="happy" appearance="codex" size={120} still round={offset}
    demoTime={{ sent: Date.now(), durationMs: 2000, offset, paused: true, markers: [],
      index: 1, cut: { first: 2, key: 13, last: 17 } }} />
  const ui = render(show(1000))
  await advance(2500)
  expect(invoke).toHaveBeenLastCalledWith('read_pack_strip', { packId: 'demo', assetId: 8, index: 2 })
  expect(drawImage).toHaveBeenCalledTimes(1)
  expect(drawImage.mock.calls[0]?.[1]).toBe(10)
  ui.rerender(show(0))
  await advance()
  expect(drawImage.mock.calls[1]?.[1]).toBe(20)
})

it('uses the wearing pet’s duet binding and never reuses stale desktop cuts on fallback', async () => {
  const { paint, view } = setup(18)
  view.unmount()
  invoke.mockClear()
  invoke.mockImplementation(async (cmd, args) => {
    if (cmd === 'resolve_pack_action') {
      if (args.action === 'duet:give') return { requestedAction: args.action, resolvedAction: args.action, regions,
        candidates: [{ kind: 'strip', assetId: 7, frameCount: 18, fps: 12, perStrip: 6,
          cut: { firstFrame: 6, lastFrame: 11, mode: 'hold', markers: [] } }] }
      return { resolvedAction: args.action === 'duet:wave' ? 'core:idle' : 'happy', regions,
        candidates: [{ assetId: 1, kind: 'still', frameCount: 1 }] }
    }
    if (cmd === 'read_pack_strip') return testPng('part', 6)
    if (cmd === 'read_pack_still') return testPng('still')
    throw Error(cmd)
  })
  const show = (action: string, first: number) => <Fairy purpose="desktop" target="desktop/1"
    packId="demo" instanceId="codex" action={action} pose="happy" appearance="codex" size={120} round={first}
    demoTime={first < 0 ? undefined : { sent: Date.now(), durationMs: 2000, offset: 1000, paused: true,
      markers: [], index: 0, cut: { first, key: first + 3, last: first + 5 } }} />
  const ui = render(show('duet-give', 6))
  await advance()
  expect(invoke).toHaveBeenCalledWith('resolve_pack_action', { packId: 'demo', action: 'duet:give',
    sourceId: 'builtin', petId: 'codex' })
  expect(invoke).toHaveBeenLastCalledWith('read_pack_strip', { packId: 'demo', assetId: 7, index: 1 })
  expect(paint.mock.calls[0]?.[1]).toBe(60)
  expect(getFrame(ui.container.querySelector('canvas')!)?.fallback).toBeUndefined()
  ui.rerender(show('duet-give', 0))
  await advance()
  expect(invoke).toHaveBeenLastCalledWith('read_pack_still', { packId: 'demo', assetId: 1 })
  ui.rerender(show('duet-wave', -1))
  await advance()
  expect(invoke).toHaveBeenCalledWith('resolve_pack_action', { packId: 'demo', action: 'duet:wave',
    sourceId: 'builtin', petId: 'codex' })
  expect(invoke.mock.calls.filter(([cmd]) => cmd === 'read_pack_strip')).toHaveLength(1)
  expect(invoke.mock.calls.filter(([cmd, args]) => cmd === 'resolve_pack_action' && args.action === 'happy')).toHaveLength(2)
})

it('requests optional drawings only for the moving original and clears them on a generic frame', async () => {
  const { view } = setup(6)
  const show = (localPose?: string, still = false) => <Fairy purpose="desktop" target="desktop/1"
    packId="demo" instanceId="codex" action="idle" localPose={localPose} still={still}
    appearance="codex" pose="idle" size={120} />
  const last = () => invoke.mock.calls.filter(([name]) => name === 'resolve_pack_action').at(-1)![1]
  view.rerender(show('touch:tail'))
  await advance()
  expect(last()).toMatchObject({ action: 'idle', localPose: 'touch:tail' })
  view.rerender(show('touch:ear-left'))
  await advance()
  expect(last().localPose).toBe('touch:ear-left')
  view.rerender(show())
  await advance()
  expect(last().localPose).toBeUndefined()
  view.rerender(show('touch:tail', true))
  await advance()
  expect(last().localPose).toBeUndefined()
})

it('uses only the current touch drawing’s own zones and returns control at its real cut end', async () => {
  const { view } = setup(6)
  const ended = vi.fn()
  const zone = { shape: 'rect', base: 'head', accepts: ['touch'], priority: 5,
    x: 0, y: 0, width: 1, height: 1 }
  invoke.mockImplementation(async command => {
    if (command === 'resolve_pack_action') return {
      requestedAction: 'art:ear', resolvedAction: 'art:ear', regions, idleStillId: 1,
      hotspots: [{ ...zone, id: 'wrong', action: 'core:idle' },
        { ...zone, id: 'ear', action: 'art:ear', firstFrame: 1, lastFrame: 2 }],
      candidates: [{ kind: 'strip', assetId: 2, frameCount: 6, fps: 10, perStrip: 6,
        cut: { firstFrame: 0, lastFrame: 3, mode: 'once', markers: [] } }],
    }
    if (command === 'read_pack_strip') return testPng('cells', 6)
    throw Error(command)
  })
  view.rerender(<Fairy purpose="desktop" target="desktop/1" packId="demo" instanceId="codex"
    action="touched" localPose="touch:ear" onPoseEnd={ended} appearance="codex" pose="happy" size={120} />)
  const hit = () => getFrame(view.container.querySelector('canvas')!)?.hotspotAt?.(.5, .5)?.id
  await advance()
  expect(hit()).toBeUndefined()
  await advance(150)
  expect(hit()).toBe('ear')
  await advance(200)
  expect(hit()).toBeUndefined()
  expect(ended).not.toHaveBeenCalled()
  await advance(60)
  expect(ended).toHaveBeenCalledOnce()
  expect(invoke.mock.calls.some(([cmd]) => cmd === 'read_pack_still')).toBe(false)
})

it('publishes the active edge strip grip and clears it on a static substitute', async () => {
  const { view } = setup(6)
  view.unmount()
  const markers = [{ id: 'hand', atMs: 0, x: .25, y: .52 }]
  invoke.mockImplementation(async (cmd, args) => {
    if (cmd === 'resolve_pack_action') return {
      requestedAction: args.action, resolvedAction: args.action, regions,
      candidates: [{ kind: 'strip', assetId: 7, frameCount: 6, fps: 12, perStrip: 6,
        cut: { firstFrame: 0, lastFrame: 5, mode: 'hold', markers } }],
    }
    if (cmd === 'read_pack_strip') return testPng('part', 6)
    if (cmd === 'read_pack_still') return testPng('still')
    throw Error(cmd)
  })
  const show = (still: boolean) => <Fairy purpose="desktop" target="desktop/1" packId="demo" instanceId="codex"
    action="interaction:edge-peek-left" sourceId="builtin" pose="idle" appearance="codex" size={120} still={still} />
  const ui = render(show(false))
  await advance()
  const current = () => getFrame(ui.container.querySelector('canvas')!)?.interaction
  expect(current()?.markers).toEqual(markers)
  ui.rerender(show(true))
  await advance()
  expect(current()?.media).toBe('静态图')
  expect(current()?.markers).toBeUndefined()
})

it('loops an 11-frame strip without interpreting the padding as a sixth tail frame', async () => {
  const { view, paint, reads, released } = setup(11)
  const atob = vi.spyOn(window, 'atob')
  await advance(1100)
  expect(reads).toEqual([0, 1])
  expect(paint.mock.calls[10]?.slice(1, 5)).toEqual([80, 0, 20, 10])
  expect(paint.mock.calls[11]?.slice(1, 5)).toEqual([0, 0, 20, 10])
  expect(atob).not.toHaveBeenCalled()
  view.unmount()
  await advance()
  expect(released.sort()).toEqual([0, 1])
})
