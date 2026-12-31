// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { canvasFrame, type RenderFrame } from './frame'
import { inverse, poseLayers, project, swing, validLayers, type Rig } from './layers'
import { createLiftRenderer } from './liftRenderer'
import type { LiftInput } from './pack'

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
  invoke.mockImplementation(async (_, { assetId }) => btoa(String(assetId)))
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
  expect(a.publish.mock.lastCall![0].hotspotAt?.(.18, .4)?.id).toBe('bag')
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
  expect(close).toHaveBeenCalledTimes(9)
  expect(a.publish).not.toHaveBeenCalled()
})
