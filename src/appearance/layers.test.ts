// @vitest-environment jsdom
import { testPng } from './pngFixture'
import { afterEach, expect, it, vi } from 'vitest'
import { canvasFrame, type RenderFrame } from './frame'
import { inverse, poseLayers, project, swing, validLayers, type Rig } from './layers'
import { createLiftRenderer } from './liftRenderer'
import { packAdapter } from './packAdapter'
import { createRenderer } from './renderer'
import type { Hotspot, LiftInput } from './pack'

const invoke = vi.hoisted(() => vi.fn())
vi.mock('@tauri-apps/api/core', () => ({ invoke }))
const p = (x: number, y = .5) => ({ x, y })
const part = (id: string, z: number, x: number, parent?: string) =>
  ({ id, z, joint: p(x), pivot: p(x), visible: true, limit: 24, asset: z, parent })
const rig: Rig = {
  version: 1, width: 640, height: 320, rootGrip: p(.5), foot: p(.5, 1), fallback: 'core:idle',
  actions: ['lift', 'swing', 'shake', 'long', 'release'],
  parts: [
    { ...part('left', 3, .2, 'body'), grips: ['bag'] },
    { ...part('body', 2, .5), expressions: { shake: 7, long: 8 } },
    { ...part('right', 1, .8, 'body'), grips: ['tail'] },
  ],
}
const input: LiftInput = { phase: 'lift', round: 1, tilt: 0, grip: p(.18, .4), hotspot: 'bag',
  pressed: { id: 'bag', action: 'core:idle', shape: 'rect', x: 0, y: 0, width: .3, height: 1,
    base: 'body', priority: 1, accepts: ['grip'] } }

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.useRealTimers()
  invoke.mockReset()
})

it('checks joint depth, IDs, expression exclusivity, and bounded unique textures', () => {
  expect(validLayers(rig)).toBe(true)
  const repeat = (count: number) => Array.from({ length: count }, (_, i) => part('a' + i, i, .1))
  const chain = (count: number) => repeat(count).map((p, i) => ({ ...p, parent: i ? 'a' + (i - 1) : undefined }))
  expect(validLayers({ ...rig, parts: chain(6) })).toBe(true)
  expect(validLayers({ ...rig, parts: chain(7) })).toBe(false)
  expect(validLayers({ ...rig, parts: repeat(16) })).toBe(true)
  expect(validLayers({ ...rig, parts: repeat(17) })).toBe(false)
  const many = repeat(16)
  expect(validLayers({ ...rig, parts: many.map((p, i) => ({ ...p, expressions: { shake: i + 1 } })) })).toBe(false)
  expect(validLayers({ ...rig, parts: many.map(p => ({ ...p, expressions: { shake: 1 } })) })).toBe(true)
  expect(validLayers({ ...rig, parts: many.map(p => ({ ...p, expressions: { shake: 1, long: 2 } })) })).toBe(false)
  for (const invalid of [{ limit: 61 }, { limit: NaN }, { pivot: p(-.1) }, { joint: p(Infinity) }, { asset: -1 },
    { asset: 'file.png' }, { parent: 'missing' }, { parent: 'left' }, { id: 'right' }, { grips: ['tail'] },
    { expressions: { flying: 3 } }, { script: 'off' }])
    expect(validLayers({ ...rig, parts: [{ ...rig.parts[0], ...invalid }, ...rig.parts.slice(1)] })).toBe(false)
  const author = { stills: new Map([['pose', 1]]), hotspots: [input.pressed!] }
  const slot = { ...rig.parts[1], asset: 'pose', expressions: {}, grips: ['bag'] }
  expect(validLayers({ ...rig, parts: [slot] }, author)).toBe(true)
  expect(validLayers({ ...rig, parts: [{ ...slot, asset: 'unknown' }] }, author)).toBe(false)
  expect(validLayers({ ...rig, parts: [slot] }, { ...author, hotspots: [] })).toBe(false)
})

it.each(['bag', 'tail', undefined])('locks the actual %s grip and joins children even when drawn behind their parent', hotspot => {
  const angles = new Map([['left', 14], ['body', -17], ['right', -11]])
  const grip = p(hotspot === 'bag' ? .11 : hotspot === 'tail' ? .9 : .48, .35)
  const pose = poseLayers(rig, { ...input, grip, hotspot }, angles, 'shake')
  const [right, body, left] = pose.layers
  expect(pose.layers.map(l => l.asset)).toEqual([1, 7, 3])
  const locked = hotspot === 'bag' ? left! : hotspot === 'tail' ? right! : body!
  const world = project(locked.t, inverse(locked.rest, grip))
  for (const size of [77, 100, 180]) {
    expect((1 - world.x) * size).toBeCloseTo((1 - grip.x) * size, 9)
    expect(world.y * size).toBeCloseTo(grip.y * size, 9)
  }
  for (const child of [right!, left!]) {
    const parent = project(body!.t, pose.toCanvas(child.part.joint))
    const connected = project(child.t, pose.toCanvas(child.part.pivot))
    expect(connected.x).toBeCloseTo(parent.x, 9)
    expect(connected.y).toBeCloseTo(parent.y, 9)
  }
  const idle = poseLayers(rig, input, new Map(), 'lift')
  const base = idle.toCanvas(rig.foot)
  expect(project(idle.layers[1]!.t, base)).toEqual(base)
})

it('integrates damping by elapsed time, respects reversal limits and retires stale velocities', () => {
  const run = (fps: number) => {
    let joint = { angle: 0, velocity: 0 }
    for (let i = 0; i < fps; i++) {
      joint = swing(joint, i < fps / 2 ? 12 : -12, 24, 1 / fps)
      expect(Math.abs(joint.angle)).toBeLessThanOrEqual(24)
    }
    return joint
  }
  expect(run(30).angle).toBeCloseTo(run(120).angle, 8)
  expect(swing(run(60), 99, 20, .6)).toEqual({ angle: 20, velocity: 0 })
  let moving = run(60)
  for (let i = 0; i < 180; i++) moving = swing(moving, 0, 24, 1 / 60)
  expect(moving).toEqual({ angle: 0, velocity: 0 })
})

function mockCanvas() {
  vi.useFakeTimers()
  const draw = vi.fn(), transform = vi.fn(), close = vi.fn()
  const context = { clearRect: vi.fn(), drawImage: draw, setTransform: transform, save: vi.fn(), restore: vi.fn(),
    getImageData: () => ({ width: 2, height: 2, data: new Uint8ClampedArray(16).fill(255) }) } as unknown as CanvasRenderingContext2D
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context)
  invoke.mockImplementation(async (_, { assetId }) => testPng(String(assetId)))
  let index = 0
  vi.stubGlobal('createImageBitmap', async () => ({ width: 2, height: 2, close, id: [3, 2, 7, 8, 1][index++] }))
  function player() {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 2
    const frame = canvasFrame(canvas, context)
    frame.flat = { layers: rig }
    const publish = vi.fn<(frame: RenderFrame) => void>()
    return { frame, publish, display: createLiftRenderer(canvas, publish) }
  }
  return { draw, transform, close, player }
}

it('shares stills, keeps a private expression through release and stops drawing once settled', async () => {
  const { draw, close, player } = mockCanvas()
  const a = player(), b = player()
  a.display.commit(a.frame, { ...input, phase: 'shake' }, 'pack')
  b.display.commit(b.frame, input, 'pack')
  await vi.advanceTimersByTimeAsync(60)
  expect(invoke).toHaveBeenCalledTimes(5)
  expect(draw.mock.calls.slice(-6).map(([bitmap]) => bitmap.id)).toEqual([1, 7, 3, 1, 2, 3])
  expect(a.publish.mock.lastCall![0].hotspotAt?.(.18, .4)).toBeUndefined()
  a.display.update({ ...input, phase: 'release', tilt: 13 }, 'pack')
  await vi.advanceTimersByTimeAsync(2200)
  expect(draw.mock.calls.slice(-3).map(([bitmap]) => bitmap.id)).toEqual([1, 7, 3])
  const count = draw.mock.calls.length
  await vi.advanceTimersByTimeAsync(2000)
  expect(draw).toHaveBeenCalledTimes(count)
  a.display.update(undefined, 'pack')
  expect(a.publish.mock.lastCall![0]).toBe(a.frame)
  expect(close).not.toHaveBeenCalled()
  b.display.invalidate()
  await vi.advanceTimersByTimeAsync(10)
  expect(close).toHaveBeenCalledTimes(5)
  expect(vi.getTimerCount()).toBe(0)
})

it('keeps the flat tilted surface after failed decodes and never commits retired loads', async () => {
  const { transform, close, player } = mockCanvas()
  const a = player()
  invoke.mockRejectedValueOnce(Error())
  const tilted = a.display.commit(a.frame, { ...input, tilt: 20 }, 'pack')
  expect(tilted.localAt?.(.18, .4).x).toBeCloseTo(.18)
  expect(transform).toHaveBeenCalledOnce()
  await vi.advanceTimersByTimeAsync(60)
  expect(close).toHaveBeenCalledTimes(4)
  expect(a.publish).not.toHaveBeenCalled()
  a.display.invalidate()
  a.display.commit(a.frame, input, 'pack')
  a.display.invalidate()
  await vi.advanceTimersByTimeAsync(60)
  expect(close).toHaveBeenCalledTimes(4) // superseded before decoding
  expect(a.publish).not.toHaveBeenCalled()
})

it('re-grabs another visible part only within its current action and absolute frame range', async () => {
  const { draw, close } = mockCanvas()
  const canvas = document.createElement('canvas')
  // The source strip is followed by the five normalized part images.
  const ids = [0, 3, 2, 7, 8, 1]
  vi.stubGlobal('createImageBitmap', async () => {
    const id = ids.shift() ?? 0
    return { width: id ? 2 : 4, height: 2, close, id }
  })
  const masks: Record<number, number[]> = {
    3: [255, 0, 0, 0], // top left bag
    2: [0, 0, 255, 255], // body covering the lower part of the tail
    1: [0, 255, 0, 255],
  }
  let transparent = false
  vi.spyOn(canvas.getContext('2d')!, 'getImageData').mockImplementation(() => {
    const args = draw.mock.lastCall!
    const alpha = args.length === 3 ? masks[args[0].id] : [255, transparent ? 0 : 255, 255, 255]
    const data = new Uint8ClampedArray(16)
    alpha?.forEach((value, i) => { data[i * 4 + 3] = value })
    return { width: 2, height: 2, data } as ImageData
  })
  const airborne = 'interaction:airborne'
  const zones: Hotspot[] = [
    input.pressed!,
    { ...input.pressed!, id: 'tail', x: .65, action: airborne, firstFrame: 2, lastFrame: 2 },
    { ...input.pressed!, id: 'bag-air', action: airborne, firstFrame: 3, lastFrame: 3 },
  ]
  const layers = { ...rig, parts: rig.parts.map(p => p.id === 'left' ? { ...p, grips: ['bag', 'bag-air'] } : p) }
  invoke.mockImplementation(async (command, { action, assetId }) => {
    if (command === 'resolve_pack_action') return {
      requestedAction: action, resolvedAction: action === airborne ? action : 'core:idle',
      regions: [], layers, hotspots: zones, candidates: [{
        assetId: 4, kind: 'strip', frameCount: 4, fps: 10, perStrip: 2,
        cut: { firstFrame: 2, lastFrame: 3, mode: 'hold', markers: [] },
      }],
    }
    if (command === 'read_pack_strip') return testPng('sheet', 2)
    if (command === 'read_pack_still') return testPng(String(assetId))
    throw Error(command)
  })
  let shown: RenderFrame | undefined
  const player = createRenderer(canvas, { pack: packAdapter }, {
    frame: frame => { shown = frame }, invalidate: () => { shown = undefined },
  })
  const display = (action: string, tilt = 0) => player.update({
    target: 'test', purpose: 'desktop', packId: 'pack', appearance: 'codex', pose: 'idle', action,
    lift: { ...input, phase: 'release', tilt },
  }, { size: 2, dpr: 1, reduced: false })
  const hit = (x: number, y: number) => shown!.hotspotAt?.(x, y)?.id
  try {
    display(airborne)
    await vi.advanceTimersByTimeAsync(40)
    expect(hit(.18, .4)).toBeUndefined() // pressed on idle, no longer valid
    expect(hit(.82, .4)).toBe('tail')
    expect(hit(.82, .6)).toBeUndefined() // occluded by body
    transparent = true
    display(airborne, 5)
    expect(hit(.82, .4)).toBeUndefined() // final composed pixel is transparent
    transparent = false
    display(airborne)
    await vi.advanceTimersByTimeAsync(400)
    expect(hit(.82, .4)).toBeUndefined()
    expect(hit(.18, .4)).toBe('bag-air') // held last frame, absolute index 3
    display('interaction:falling')
    await vi.advanceTimersByTimeAsync(40)
    expect(hit(.18, .4)).toBeUndefined() // an idle fallback cannot advertise the idle grip
    expect(hit(.82, .4)).toBeUndefined()
  } finally { player.dispose() }
})

it('never reuses textures from a different catalog generation in the same lift', async () => {
  const { close, player } = mockCanvas()
  const a = player()
  for (const catalogRevision of [4, 5]) {
    a.display.commit({ ...a.frame, flat: { layers: rig, catalogRevision } }, input, 'pack')
    await vi.advanceTimersByTimeAsync(60)
    expect(invoke.mock.lastCall![1].catalogRevision).toBe(catalogRevision)
  }
  expect(invoke).toHaveBeenCalledTimes(10)
  expect(close).toHaveBeenCalledTimes(5)
  a.display.invalidate()
  await vi.advanceTimersByTimeAsync(60)
  expect(close).toHaveBeenCalledTimes(10)
})
