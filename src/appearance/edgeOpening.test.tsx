// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { getFrame, paintGeneration } from './frame'
import type { Candidate, Plan } from './pack'
import { packAdapter } from './packAdapter'
import { testPng } from './pngFixture'
import { RenderSurface, type SurfaceProps } from './RenderSurface'

const invoke = vi.hoisted(() => vi.fn())
vi.mock('@tauri-apps/api/core', () => ({ invoke }))
const registry = { pack: packAdapter }
const advance = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

// The two original packs use one held cell, a 6-cell reveal and an uncut
// 12-cell idle. No private artwork or native user state is needed here.
function fixture(side = 'left', props: Partial<SurfaceProps> = {}) {
  vi.useFakeTimers()
  vi.stubGlobal('devicePixelRatio', 1.5)
  vi.stubGlobal('matchMedia', () => Object.assign(new EventTarget(), { matches: false }))
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  const hold = 'interaction:edge-peek-' + side, show = 'interaction:edge-show-' + side
  const sheet = (assetId: number, frameCount: number, fps: number): Candidate => ({
    kind: 'strip', assetId, frameCount, perStrip: 6, fps, hasAudio: false, hasPoster: false,
  })
  const clip = (id: number, count: number, fps: number): Plan => {
    const action = id === 1 ? hold : show
    return { requestedAction: action, resolvedAction: action, catalogRevision: 7,
      regions: [], posterAvailable: false, idleStillId: null,
      candidates: [{ ...sheet(id, count, fps), cut: { firstFrame: 0, lastFrame: count - 1,
        mode: id === 1 ? 'hold' : 'once', markers: [{ id: 'hand', atMs: 0, x: .05, y: .66 }] } }] }
  }
  const held = clip(1, 1, 1), reveal = clip(2, 6, 12)
  const idle: Plan = { resolvedAction: 'idle', regions: [], posterAvailable: false,
    idleStillId: null, candidates: [sheet(3, 12, 6)] }
  const pending: { id: number; frames: number }[] = []
  const bitmaps: { id: number; width: number; height: number; close: ReturnType<typeof vi.fn> }[] = []
  const timing = { decode: 60, fail: false }
  vi.stubGlobal('createImageBitmap', async () => {
    const { id, frames } = pending.shift()!
    if (id !== 1) await new Promise(resolve => window.setTimeout(resolve, timing.decode))
    if (timing.fail) throw Error('unavailable')
    const image = { id, width: 368 * frames, height: 368, close: vi.fn() }
    bitmaps.push(image)
    return image
  })
  invoke.mockImplementation(async (command, args) => {
    if (command === 'resolve_pack_action') {
      if (args.action === 'idle') return idle
      if (args.action === hold) return held
      return args.action === show ? reveal : { ...reveal, requestedAction: args.action, resolvedAction: args.action }
    }
    if (command === 'read_pack_still' || command === 'read_pack_strip') {
      const n = command === 'read_pack_strip' ? 6 : undefined
      pending.push({ id: args.assetId, frames: n ?? 1 })
      return testPng('sprite', n)
    }
    throw Error(command)
  })
  const drawImage = vi.fn()
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    drawImage, clearRect() {}, getImageData: (x: number) => ({ data: [0, 0, 0, x < 42 ? 255 : 0] }),
  } as unknown as CanvasRenderingContext2D)
  const received: (string | undefined)[] = []
  const surface = (action: string, other: Partial<SurfaceProps> = {}) => <RenderSurface
    registry={registry} target="desktop/0" purpose="desktop" instanceId="codex" ownerRevision={12} revision={0}
    packId="mail" appearance="codex" size={164} pose={action === show ? 'happy' : 'idle'} action={action}
    sourceId={action === 'idle' ? undefined : 'builtin'} round={action === 'idle' ? undefined : 7}
    onPaint={canvas => received.push(getFrame(canvas)?.interaction?.request)} {...props} {...other} />
  const ui = render(surface(hold))
  const canvas = ui.container.querySelector('canvas')!
  const change = (action = show, patch?: Partial<SurfaceProps>) => ui.rerender(surface(action, patch))
  const hide = () => { hidden.mockReturnValue(true); document.dispatchEvent(new Event('visibilitychange')) }
  const reads = (id: number) => invoke.mock.calls.filter(([cmd, args]) => cmd === 'read_pack_strip' && args.assetId === id)
  return { canvas, received, change, drawImage, hold, show, held, reveal, idle, timing, hide, reads, bitmaps, unmount: ui.unmount }
}

it.each(['left','right'])('opens the %s hand and returns to idle before the first frame callback', async side => {
  const app = fixture(side)
  await advance(3000)
  const original = getFrame(app.canvas)!
  expect(original.interaction?.media).toBe('静态图')
  expect(app.received).toEqual([app.hold])
  expect(app.reads(2)).toHaveLength(1)
  expect(invoke).toHaveBeenCalledWith('resolve_pack_action', expect.objectContaining({
    action: app.show, packId: 'mail', sourceId: 'builtin', petId: 'codex',
  }))
  app.change()
  expect(getFrame(app.canvas)).toBe(original)
  const samples: (string | undefined)[] = []
  requestAnimationFrame(() => samples.push(getFrame(app.canvas)?.interaction?.request))
  await advance(17)
  expect(samples).toEqual([app.show])
  expect(paintGeneration(original)).toBeUndefined()
  const current = getFrame(app.canvas)!
  expect(current.interaction).toMatchObject({ request: app.show, selected: app.show, media: '精灵图' })
  expect(current.alphaAt(.05, .66)).toBe(255)
  expect(current.alphaAt(.9, .66)).toBe(0)
  expect(app.reads(2)).toHaveLength(1)
  await advance(470)
  expect(getFrame(app.canvas)?.interaction?.final).toBe(true)
  expect(app.reads(3)).toHaveLength(1)
  app.change('idle')
  requestAnimationFrame(() => samples.push(getFrame(app.canvas) ? 'idle' : 'blank'))
  await advance(17)
  expect(samples).toEqual([app.show, 'idle'])
  expect(getFrame(app.canvas)?.interaction).toBeUndefined()
  expect(app.drawImage.mock.calls.at(-1)?.[0].id).toBe(3)
  app.unmount()
  await advance(1000)
  for (const bitmap of app.bitmaps) expect(bitmap.close).toHaveBeenCalledOnce()
})

it.each([
  ['pack', { packId: 'other' }], ['owner', { instanceId: 'antigravity' }], ['slot', { target: 'desktop/1' }],
  ['version', { revision: 1 }], ['profile', { ownerRevision: 13 }], ['round', { round: 8 }],
  ['source', { sourceId: 'other' }], ['group', { purpose: 'group' }], ['demo', { demoRoll: .3 }],
  ['size', { size: 122 }], ['direction', { action: 'interaction:edge-show-right' }],
] satisfies [string, Partial<SurfaceProps>][])('does not transfer to a changed %s', async (_, patch) => {
  const app = fixture()
  await advance(80)
  const bitmap = app.bitmaps[1]!
  app.change(app.show, patch)
  await advance(16)
  expect(bitmap.close).toHaveBeenCalledOnce()
  expect(getFrame(app.canvas)).toBeNull()
  expect(app.reads(2)).toHaveLength(2)
  await advance(60)
  expect(app.drawImage.mock.calls.at(-1)?.[0]).not.toBe(bitmap)
})

it.each(['hidden', 'unmounted', 'timeout', 'replaced'] as const)('closes a %s late decode only once', async reason => {
  const app = fixture()
  app.timing.decode = 550
  await advance(20)
  if (reason === 'hidden') app.hide()
  if (reason === 'unmounted') app.unmount()
  if (reason === 'replaced') app.change()
  await advance(540)
  expect(app.received).toEqual([app.hold])
  expect(app.bitmaps[1]!.close).toHaveBeenCalledOnce()
  if (reason === 'timeout') {
    app.change()
    await advance(410)
    expect(getFrame(app.canvas)).toBeNull()
    expect(app.reads(2)).toHaveLength(2)
  }
  if (reason !== 'unmounted') app.unmount()
  await advance(1000)
  for (const image of app.bitmaps) expect(image.close).toHaveBeenCalledOnce()
})

it.each(['catalog', 'substitution', 'video', 'multiple', 'model', 'denied'] as const)(
  'leaves a %s plan for normal playback without warming a strip', async reason => {
    const app = fixture()
    if (reason === 'catalog') app.reveal.catalogRevision = 8
    if (reason === 'substitution') app.reveal.resolvedAction = 'core:idle'
    if (reason === 'video') app.reveal.candidates[0]!.kind = 'video'
    if (reason === 'multiple') app.reveal.candidates.push({ ...app.reveal.candidates[0]!, variant: 2 })
    if (reason === 'model') app.reveal.model = {} as Plan['model']
    if (reason === 'denied') app.reveal.reason = '未绑定'
    await advance(200)
    expect(app.reads(2)).toHaveLength(0)
    expect(app.received).toEqual([app.hold])
  })

it.each([{ purpose: 'preview' }, { purpose: 'group' }, { still: true }, { sourceId: 'test' },
  { demoRoll: .4 }, { ownerRevision: undefined }, { round: undefined }] satisfies Partial<SurfaceProps>[])(
  'skips preparation outside direct animated desktop play %j', async patch => {
    const app = fixture('left', patch)
    await advance(100)
    expect(app.received).toEqual([app.hold])
    expect(invoke.mock.calls.filter(([cmd]) => cmd === 'resolve_pack_action')).toHaveLength(1)
  })

it('reads the starting shard of a cut and does not reuse it for the next shard', async () => {
  const app = fixture()
  const asset = app.reveal.candidates[0]!
  asset.frameCount = 18
  Object.assign(asset.cut!, { firstFrame: 10, lastFrame: 15 })
  await advance(75)
  expect(app.reads(2)[0]?.[1]).toEqual({ packId: 'mail', assetId: 2, catalogRevision: 7, index: 1 })
  app.change()
  await advance(1)
  expect(app.drawImage.mock.calls.at(-1)?.slice(1, 5)).toEqual([368 * 4, 0, 368, 368])
  await advance(270)
  expect(app.reads(2).map(([, args]) => args.index)).toEqual([1, 2])
  expect(app.reads(3)).toHaveLength(0)
  expect(app.bitmaps[1]!.close).toHaveBeenCalledOnce()
})

it('releases a prepared idle on a profile edit while the same reveal remains mounted', async () => {
  const app = fixture()
  await advance(80)
  app.change()
  await advance(100)
  const priorIdle = app.bitmaps.find(b => b.id === 3)!
  app.change(app.show, { ownerRevision: 13 })
  await advance()
  expect(priorIdle.close).toHaveBeenCalledOnce()
  app.change('idle', { ownerRevision: 13 })
  await advance(20)
  expect(getFrame(app.canvas)).toBeNull()
})

it('keeps the real hold on a failed opening read and retries through normal playback', async () => {
  const app = fixture()
  await advance(10)
  app.timing.fail = true
  await advance(100)
  expect(app.received).toEqual([app.hold])
  expect(getFrame(app.canvas)?.interaction?.request).toBe(app.hold)
  app.timing.fail = false
  app.change()
  await advance(17)
  expect(getFrame(app.canvas)?.interaction?.request).toBe(app.hold)
  await advance(60)
  expect(app.received).toEqual([app.hold, app.show])
  expect(app.reads(2)).toHaveLength(2)
})

it.each(['hidden', 'dpr', 'reduced', 'group', 'unmounted'] as const)(
  'immediately retires an unused %s opening even if the action is unchanged', async reason => {
    const app = fixture()
    await advance(100)
    const warm = app.bitmaps[1]!
    if (reason === 'hidden') app.hide()
    if (reason === 'unmounted') app.unmount()
    if (reason === 'group') app.change(app.hold, { purpose: 'group' })
    if (reason === 'reduced') app.change(app.hold, { still: true })
    if (reason === 'dpr') {
      vi.stubGlobal('devicePixelRatio', 2)
      window.dispatchEvent(new Event('resize'))
    }
    expect(warm.close).toHaveBeenCalledOnce()
    expect(app.drawImage.mock.calls.some(([image]) => image === warm)).toBe(false)
    if (reason !== 'unmounted') app.unmount()
    await advance(500)
    expect(warm.close).toHaveBeenCalledOnce()
  })

it('keeps the final held hand valid for a normal idle transfer even if later cells were suppressed', async () => {
  const app = fixture()
  await advance(100)
  app.change()
  await advance(20)
  const first = getFrame(app.canvas)!
  first.flat!.keepHand = () => true
  await advance(440)
  expect(getFrame(app.canvas)).toBe(first)
  app.change('idle')
  await advance(1)
  expect(getFrame(app.canvas)).toBeTruthy()
  expect(app.drawImage.mock.calls.at(-1)?.[0].id).toBe(3)
})

it.each(['show', 'idle'])('closes a transferred %s strip if retired before the first microtask', async next => {
  const app = fixture()
  await advance(75)
  app.change()
  if (next === 'idle') {
    await advance(100)
    app.change('idle')
  }
  const painted = app.received.length
  app.unmount()
  await advance(1000)
  expect(app.received).toHaveLength(painted)
  expect(app.bitmaps.map(b => b.id)).toEqual(next === 'idle' ? [1, 2, 3] : [1, 2])
  for (const bitmap of app.bitmaps) expect(bitmap.close).toHaveBeenCalledOnce()
})

it.each(['mapped', 'another round', 'replacement'])('leaves an %s idle request to ordinary loading', async mode => {
  const app = fixture()
  await advance(75)
  app.change()
  await advance(130)
  const pending = app.bitmaps.find(b => b.id === 3)!
  app.change('idle', mode === 'mapped' ? { sourceId: 'builtin', localPose: 'bar-leave' } :
    mode === 'another round' ? { round: 9 } : { packId: 'replacement' })
  await advance(15)
  expect(getFrame(app.canvas)).toBeNull()
  expect(pending.close).toHaveBeenCalledOnce()
})
