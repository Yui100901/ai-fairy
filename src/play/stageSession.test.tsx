// @vitest-environment jsdom
import { testPng } from '../appearance/pngFixture'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import library from '../../schemas/ai-fairy-actions-v1.paper.json'
import { validateActionLibrary, type ActionId } from '../appearance/actionProtocol'
import { autoView } from '../appearance/model3d'
import { freeModelSlots } from '../appearance/modelPlayer'
import type { Candidate, Plan } from '../appearance/pack'
import { defaults } from '../profiles/model'
import { inspectDemo } from './inspectDemo'
import { ScorePreview } from './ScorePreview'
import { arrange, boxes, compose, scene as broadcastScene } from './broadcast/compose'
import { rehearsal, type Score } from './score'
import { cueAt, stagePlan, type Media } from './stagePlan'
import { propPosition, startStage, type Presented } from './stageSession'

const { invoke, openScene } = vi.hoisted(() => ({ invoke: vi.fn(), openScene: vi.fn() }))
vi.mock('@tauri-apps/api/core', () => ({ invoke, isTauri: () => false }))
vi.mock('../appearance/Fairy', () => ({ Fairy: () => <span>普通姿态</span> }))
vi.mock('../appearance/three', () => ({ openScene }))

const checked = validateActionLibrary(library)
if (!checked.ok) throw Error(checked.diagnostics[0]?.message)
const valid = checked.value
const { atoms, composites } = valid
type Format = Media['kind']

function fixture(...formats: Format[]) {
  const cast = formats.map((format, i) => ({
    ...defaults().pets[0]!, packId: format, id: 'pet-' + i, name: format + '-' + i,
  }))
  const atomMap = new Map(atoms.map(a => [a.id, a]))
  const actions = cast.map(() => new Map(atoms.map(a => [a.id, a.id])))
  const plans = formats.map(format => new Map(atoms.map((atom, i): [ActionId, Plan] => {
    const id = atom.markers[0]!.id
    const atMs = id === 'release' ? 400 : 450
    const item: Candidate = {
      assetId: i, kind: 'strip', frameCount: 24, fps: 20, perStrip: 4, hasAudio: true, hasPoster: false,
      cut: { mode: 'hold', markers: [{ id, atMs, x: .75, y: .25 }] },
    }
    const base: Plan = { requestedAction: atom.id, resolvedAction: atom.id, posterAvailable: false,
      candidates: [], idleStillId: null, regions: [], catalogRevision: 7 }
    if (format === 'strip') return [atom.id, { ...base, candidates: [item] }]
    const joint = format === 'vrm' ? { bone: 'leftHand' } : { node: 'glove' }
    return [atom.id, { ...base,
      model: { type: format, view: autoView, clips: {}, expressions: [], assetId: 0,
        animations: [{ name: '', duration: 1 }] },
      modelBinding: { packId: format, revision: 'v1', slots: [{ action: atom.id, clips: [{
        index: 0, weight: 1, cut: { mode: 'hold', markers: [{ id, atMs, ...joint }] },
      }] }] },
    }]
  })))
  const score: Score = { ...rehearsal(composites[cast.length - 2]!, actions), atoms: atomMap, plans }
  return { cast, score, plans, run: () => stagePlan(score, cast) }
}

function scene() {
  const output = document.createElement('canvas')
  output.width = output.height = 128
  return {
    update: vi.fn(), seek: vi.fn(), dispose: vi.fn(), stats: vi.fn(() => ({})),
    draw: vi.fn(() => output), project: vi.fn(() => ({ x: .25, y: .5 })),
  }
}

let opens: ReturnType<typeof scene>[]
let closes: ReturnType<typeof vi.fn>[]
const active: ReturnType<typeof startStage>[] = []
const sheet = () => testPng('a', 4)
const settle = async () => { await vi.dynamicImportSettled(); await vi.advanceTimersByTimeAsync(0) }
const read = async (name: string) => {
  if (name === 'read_pack_strip') return sheet()
  if (name === 'read_pack_model') return new ArrayBuffer(32)
  throw Error('unexpected media read')
}
beforeEach(() => {
  vi.useFakeTimers()
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) { this.open = true },
    close(this: HTMLDialogElement) { this.open = false },
  })
  opens = []
  closes = []
  openScene.mockImplementation(async () => {
    const instance = scene()
    opens.push(instance)
    return instance
  })
  invoke.mockImplementation(read)
  vi.stubGlobal('createImageBitmap', async () => {
    const close = vi.fn()
    closes.push(close)
    return { width: 16, height: 4, close }
  })
  const data = new Uint8ClampedArray(4 * 4 * 4)
  for (const cell of [5, 6, 9, 10]) data[cell * 4 + 3] = 255
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    drawImage: vi.fn(), clearRect: vi.fn(), getImageData: () => ({ data, width: 4, height: 4 }),
  } as unknown as CanvasRenderingContext2D)
})
afterEach(() => {
  cleanup()
  active.splice(0).forEach(s => s.dispose())
  expect(freeModelSlots()).toBe(2)
  for (const close of closes) expect(close).toHaveBeenCalledOnce()
  for (const item of opens) expect(item.dispose).toHaveBeenCalledOnce()
  openScene.mockReset()
  invoke.mockReset()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

function start(...formats: Format[]) {
  const { run } = fixture(...formats)
  const frames: Presented[] = []
  const fail = vi.fn()
  const outputs = formats.map(() => document.createElement('canvas'))
  const session = startStage(run(), outputs, frame => frames.push(frame), fail)
  active.push(session)
  return { ...session, frames, fail, outputs }
}

describe('mixed stage with a virtual clock', () => {
  it.each<[Format, Format]>([['strip', 'vrm'], ['vrm', 'strip'], ['strip', 'strip'],
    ['glb', 'strip'], ['glb', 'vrm'], ['vrm', 'vrm']])('aligns %s with %s', async (a, b) => {
    const { seek, frames, fail } = start(a, b)
    await settle()
    expect(fail).not.toHaveBeenCalled()
    expect(frames.map(f => f.ms)).toEqual([0])
    await seek(400)
    const released = frames.at(-1)!
    expect(released.poses[0]).toMatchObject({ kind: a, sourceMs: 400 })
    if (a === 'strip') expect(released.poses[0]!.frame).toBe(8)
    expect(released.prop?.from.slot).toBe(0)
    expect(released.prop?.to?.slot).toBe(1)
    await seek(1200)
    expect(frames.at(-1)!.poses[1]).toMatchObject({ kind: b, sourceMs: 450 })
    expect(frames.at(-1)!.prop).toEqual({ from: { slot: 1, point: expect.any(Object) } })
    await seek(0)
    await seek(1200)
    expect(frames.at(-1)!.poses).toEqual(frames[2]!.poses)
    expect(frames.at(-1)!.prop).toEqual(frames[2]!.prop)
    expect(frames.at(-1)!.measurements.map(m => m.marker)).toEqual(['catch'])
    await seek(2000)
    expect(frames.at(-1)!.prop).toBeUndefined()
    expect(invoke.mock.calls.every(([cmd]) => ['read_pack_strip', 'read_pack_model'].includes(cmd))).toBe(true)
    if (a === b && a === 'vrm') {
      expect(opens).toHaveLength(2)
      expect(opens[0]!.seek.mock.calls).not.toEqual(opens[1]!.seek.mock.calls)
      expect(invoke.mock.calls.filter(([cmd]) => cmd === 'read_pack_model')).toHaveLength(1)
    }
  })

  it('uses visible bounds, responsive scale and mirrored endpoints exactly once across both relay legs', async () => {
    const { seek, frames } = start('strip', 'glb', 'vrm')
    await settle()
    const box = { left: 50, top: 20, width: 600, height: 200 }
    const actors = [50, 250, 450].map(left => ({ left, top: 20, width: 160, height: 160 }))
    const position = () => propPosition(frames.at(-1)!, box, actors, [true, false, false])
    await seek(400)
    expect(position()).toEqual({ x: 60, y: 60 })
    await seek(800)
    expect(position()!.x).toBe(150)
    expect(position()!.y).toBeLessThan(70)
    await seek(1200)
    expect(position()).toEqual({ x: 240, y: 80 })
    await seek(2400)
    expect(position()).toEqual({ x: 240, y: 80 })
    await seek(3200)
    expect(position()).toEqual({ x: 440, y: 80 })
    expect(opens[0]!.project).toHaveBeenCalledWith('glove')
    expect(opens[1]!.project).toHaveBeenCalledWith('bone:leftHand')
  })

  it('interpolates across several marks and both live hands within one relay clip', async () => {
    const { score, plans, run } = fixture('strip', 'vrm', 'strip')
    const atom = score.atoms!.get('starmail:catch')!
    score.atoms = new Map([...score.atoms!, [atom.id, { ...atom, markers: [
      { id: 'catch', atMs: 200 }, { id: 'release', atMs: 800 },
    ] }]])
    score.steps = score.steps.filter(s => s.id !== 'resend')
    score.steps.find(s => s.id === 'receive')!.durationMs = 2400
    // The last actor uses the same logical atom at half the duration. Keep
    // its original catch instant via a separate one-marker definition.
    score.atoms = new Map([...score.atoms, ['starmail:finish', { ...atom, id: 'starmail:finish' }]])
    score.steps.find(s => s.id === 'finish')!.action = 'starmail:finish'
    plans[2]!.set('starmail:finish', { ...plans[2]!.get(atom.id)!,
      requestedAction: 'starmail:finish', resolvedAction: 'starmail:finish' })
    plans[1]!.get(atom.id)!.modelBinding!.slots[0]!.clips[0]!.cut.markers.push(
      { id: 'release', atMs: 720, bone: 'rightHand' })
    const plan = run()
    const middle = plan.parts[1]!
    expect([1200, 1800, 2400].map(ms => cueAt(middle, ms).sourceMs)).toEqual([450, 585, 720])
    const frames: Presented[] = []
    const session = startStage(plan, plans.map(() => document.createElement('canvas')), f => frames.push(f), vi.fn())
    active.push(session)
    await settle()
    opens[0]!.project.mockImplementation((...args: unknown[]) => ({ x: args[0] === 'bone:rightHand' ? .75 : .25, y: .5 }))
    await session.seek(1800)
    expect(frames.at(-1)!.prop!.from.point.x).toBe(.5)
  })

  it('refuses an idle, a video, a lost marker or a third model before opening any decoder', () => {
    const { plans, run } = fixture('strip', 'vrm')
    const plan = plans[0]!.get('starmail:throw')!
    const selected = plan.candidates[0]!
    selected.kind = 'video'
    expect(run).toThrow('可定位')
    selected.kind = 'strip'
    plan.resolvedAction = 'core:idle'
    expect(run).toThrow('可定位')
    plan.resolvedAction = plan.requestedAction!
    selected.cut!.markers[0]!.x = undefined
    expect(run).toThrow('接点')
    plan.candidates.push({ ...selected, cut: { mode: 'once', markers: [{ id: 'release', atMs: 400, x: 1, y: 1 }] } })
    expect(cueAt(run().parts[0]!, 400).frame).toEqual(8)
    expect(fixture('vrm', 'glb', 'vrm').run).toThrow('最多两块')
    expect(invoke).not.toHaveBeenCalled()
  })

  it('records the first virtual frame crossing each stop without crediting a manual jump', async () => {
    const { frames, seek } = start('strip', 'glb')
    await settle()
    await seek(415, true)
    expect(frames.at(-1)!.measurements).toEqual([
      { slot: 0, marker: 'release', expected: 400, submitted: 415, source: 400 },
    ])
    await seek(1270)
    expect(frames.at(-1)!.measurements).toHaveLength(1)
    await seek(0)
    expect(frames.at(-1)!.measurements).toHaveLength(0)
  })

  it('discards pending frames while a slow sheet loads and publishes only the latest target', async () => {
    const { frames, seek, fail } = start('strip', 'vrm')
    await settle()
    let finish!: () => void
    const blocked = new Promise<void>(resolve => { finish = resolve })
    invoke.mockImplementationOnce(async () => { await blocked; return sheet() })
    const old = seek(600)
    await settle()
    const second = seek(800), latest = seek(1100)
    expect(frames).toHaveLength(1)
    finish()
    await Promise.all([old, second, latest])
    expect(frames.map(f => f.ms)).toEqual([0, 1100])
    expect(fail).not.toHaveBeenCalled()
  })

  it('enforces a shared two-context budget, releases on loss and ignores late callbacks', async () => {
    const live = start('glb', 'vrm')
    await settle()
    expect(freeModelSlots()).toBe(0)
    const blocked = start('strip', 'glb')
    await settle()
    expect(blocked.fail).toHaveBeenCalledWith(expect.stringContaining('画布不足'))
    expect(blocked.frames).toHaveLength(0)
    expect(openScene).toHaveBeenCalledTimes(2)
    const lost = openScene.mock.calls[1]![2]
    lost('三维画布丢失')
    lost('重复回调')
    await live.seek(1200)
    expect(live.fail).toHaveBeenCalledOnce()
    expect(live.frames.map(f => f.ms)).toEqual([0])
    expect(freeModelSlots()).toBe(2)
  })

  it('aborts on a missing projected contact or failed loading without disclosing IPC data', async () => {
    openScene.mockRejectedValueOnce(Error('private path'))
    const rejected = start('vrm', 'strip')
    await settle()
    expect(rejected.fail.mock.calls[0]![0]).not.toContain('private')
    expect(rejected.frames).toHaveLength(0)
    const missing = start('vrm', 'strip')
    await settle()
    opens.at(-1)!.project.mockReturnValue(undefined as never)
    await missing.seek(400)
    expect(missing.fail).toHaveBeenCalledWith(expect.stringContaining('不可见'))
    expect(missing.frames).toHaveLength(1)
    expect(freeModelSlots()).toBe(2)
  })

  it('times out an incomplete first frame, even if a late model eventually loads', async () => {
    let finish!: () => void
    const blocked = new Promise<void>(resolve => { finish = resolve })
    invoke.mockImplementation(async name => {
      if (name === 'read_pack_model') await blocked
      return read(name)
    })
    const item = start('strip', 'vrm')
    await settle()
    await vi.advanceTimersByTimeAsync(2999)
    expect(item.frames).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(1)
    expect(item.fail).toHaveBeenCalledWith(expect.stringContaining('三秒'))
    expect(freeModelSlots()).toBe(2)
    finish()
    await settle()
    expect(openScene).not.toHaveBeenCalled()
    expect(item.frames).toHaveLength(0)
  })
})

it('resolves a swapped strip/VRM cast and model marker by metadata alone before decoding', async () => {
  const { cast, plans } = fixture('vrm', 'strip')
  const readPlan = async (pack: string, id: string) => {
    const plan = plans[pack === 'vrm' ? 0 : 1]!.get(id as ActionId)!
    if (pack === 'vrm' && id === 'starmail:throw') plan.modelBinding!.slots = []
    if (pack === 'strip' && id === 'starmail:catch') plan.resolvedAction = 'core:idle'
    return plan
  }
  const audit = await inspectDemo(valid, 'starmail:pass-paper', cast, 'paper-relay', readPlan)
  expect(audit.support).toBe('full')
  expect(audit.score?.order).toEqual([1, 0])
  expect(audit.details.join(' ')).toContain('VRM #0')
  const plan = stagePlan(audit.score!, [...cast].reverse())
  expect(plan.flights[0]!.to.cue.media.kind).toBe('vrm')
  plans[0]!.get('starmail:catch')!.modelBinding!.slots[0]!.clips[0]!.cut.markers[0]!.bone = undefined
  expect((await inspectDemo(valid, 'starmail:pass-paper', cast, 'paper-relay', readPlan)).support).toBe('unavailable')
  expect(invoke).not.toHaveBeenCalled()
  expect(openScene).not.toHaveBeenCalled()
})

it('names both relay arrivals and scrubs each release and catch to its own time', async () => {
  const { cast, score } = fixture('strip', 'glb', 'vrm')
  const view = render(<ScorePreview cast={cast} score={score} close={vi.fn()} still={false} autoPlay={false} />)
  await act(settle)
  const slider = screen.getByRole('slider') as HTMLInputElement
  for (const [name, ms] of [
    ['第 1 次放手', 400], ['第 1 次接住', 1200],
    ['第 2 次放手', 2400], ['第 2 次接住', 3200],
  ] as const) {
    fireEvent.click(screen.getByRole('button', { name }))
    await act(settle)
    expect(slider.valueAsNumber).toBe(ms)
    expect(view.container.querySelectorAll('.score-prop')).toHaveLength(1)
  }
})

it('scrubs, replays and hides the shared preview without stale text, extra props or reservations', async () => {
  const { cast, score } = fixture('strip', 'vrm')
  score.steps.push({ id: 'intro', kind: 'dialogue', atMs: 0, durationMs: 300, slot: 0, text: '准备好了吗？' })
  const close = vi.fn()
  const args = { cast, score, close, still: false, autoPlay: false }
  const view = render(<ScorePreview {...args} />)
  await act(settle)
  expect(screen.getByText('准备好了吗？')).toBeDefined()
  const slider = screen.getByRole('slider') as HTMLInputElement
  const click = async (title: string) => {
    fireEvent.click(screen.getByText(title))
    await act(settle)
    expect(view.container.querySelectorAll('.score-prop')).toHaveLength(1)
  }
  await click('第 1 次放手')
  expect(slider.valueAsNumber).toBe(400)
  expect(screen.queryByText('准备好了吗？')).toBeNull()
  await click('接住')
  expect(slider.valueAsNumber).toBe(1200)
  expect(screen.getByText(/偏差 0 ms · 源 450 ms/)).toBeDefined()
  fireEvent.click(screen.getAllByRole('checkbox')[0]!)
  expect((view.container.querySelector('canvas') as HTMLCanvasElement).style.transform).toBe('scaleX(-1)')
  await click('重播')
  expect(slider.valueAsNumber).toBe(0)
  await act(async () => { await vi.advanceTimersByTimeAsync(500) })
  await click('暂停')
  expect(slider.valueAsNumber).toBeGreaterThan(300)
  const paused = slider.value
  await act(async () => { await vi.advanceTimersByTimeAsync(400) })
  expect(slider.value).toBe(paused)
  view.rerender(<ScorePreview {...args} cast={cast.map(p => ({ ...p, generation: p.generation + 1 }))} />)
  await act(settle)
  expect(opens).toHaveLength(2)
  expect(opens[0]!.dispose).toHaveBeenCalledOnce()
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
  fireEvent(document, new Event('visibilitychange'))
  expect(close).toHaveBeenCalledOnce()
  expect(freeModelSlots()).toBe(2)
  view.unmount()
  expect(vi.getTimerCount()).toBe(0)
})

it.each(['strip', 'vrm'])('rechecks an edited %s draft even before its published revision changes', async kind => {
  const { cast, score, plans } = fixture('strip', 'vrm')
  const args = { cast, score, autoPlay: false, still: false, close: vi.fn() }
  const view = render(<ScorePreview {...args} />)
  await act(settle)
  expect(opens).toHaveLength(1)
  const cut = kind === 'strip'
    ? plans[0]!.get('starmail:throw')!.candidates[0]!.cut!
    : plans[1]!.get('starmail:catch')!.modelBinding!.slots[0]!.clips[0]!.cut
  cut.markers = []
  view.rerender(<ScorePreview {...args} />)
  await act(settle)
  expect(screen.queryByRole('alert')).not.toBeNull()
  expect(view.container.querySelector('.score-prop')).toBeNull()
  expect(opens[0]!.dispose).toHaveBeenCalledOnce()
  expect(freeModelSlots()).toBe(2)
})

it('keeps reduced-motion captions readable and waits for consent before a whole-scene substitute', async () => {
  const { cast, score } = fixture('glb', 'glb', 'vrm')
  score.steps.push({ id: 'intro', kind: 'dialogue', atMs: 500, durationMs: 300, slot: 1, text: '下一棒交给我！' })
  const args = { cast, score, close: vi.fn() }
  const view = render(<ScorePreview {...args} still />)
  expect(screen.getByText(/下一棒交给我/)).toBeDefined()
  expect(screen.getByText(/减动模式/)).toBeDefined()
  view.rerender(<ScorePreview {...args} still={false} />)
  expect(screen.getByRole('alert').textContent).toContain('最多两块')
  expect(screen.queryByText('普通姿态')).toBeNull()
  fireEvent.click(screen.getByText('改用内置姿态和对白预演'))
  expect(screen.getAllByText('普通姿态')).toHaveLength(3)
  expect(invoke).not.toHaveBeenCalled()
  expect(openScene).not.toHaveBeenCalled()
})

it.each<Format[][]>([[['strip', 'glb']], [['strip', 'glb', 'vrm']]])(
  'projects the committed mixed tracks onto the OBS canvas at every handoff (%s)', async formats => {
    const { cast, score } = fixture(...formats)
    const program = arrange(score, cast)
    expect(program.stage?.parts).toHaveLength(formats.length)
    const { seek, frames, outputs, fail } = start(...formats)
    await settle()
    const canvas = document.createElement('canvas')
    canvas.width = 640
    canvas.height = 360
    const calls: string[] = []
    const drawImage = vi.fn(() => calls.push('actor'))
    const scale = vi.fn()
    const clearRect = vi.fn()
    const fillText = vi.fn(() => calls.push('prop'))
    const ctx = { drawImage, clearRect, scale, fillText, save() {}, restore() {} } as unknown as CanvasRenderingContext2D
    Object.defineProperty(canvas, 'getContext', { value: () => ctx })
    const starts = formats.length === 3 ? [400, 2400] : [400]
    for (const start of starts) for (const ms of [start, start + 400, start + 800]) {
      await seek(ms)
      expect(fail).not.toHaveBeenCalled()
      const frame = frames.at(-1)!
      expect(frame.ms).toBe(ms)
      const point = propPosition(frame, { left: 0, top: 0, width: 960, height: 540 }, boxes(cast.length), [])
      expect(broadcastScene(program, ms, frame).prop).toMatchObject(point!)
      calls.length = 0
      compose(canvas, program, outputs, ms, false, frame)
      expect(calls).toEqual([...formats.map(() => 'actor'), 'prop'])
      expect(fillText).toHaveBeenLastCalledWith(expect.any(String), point!.x, point!.y)
      expect(scale).toHaveBeenLastCalledWith(640 / 960, 360 / 540)
      expect(clearRect).toHaveBeenLastCalledWith(0, 0, 640, 360)
    }
    expect(fail).not.toHaveBeenCalled()
    expect(() => broadcastScene(program, 0, frames.at(-1)!)).toThrow('时钟')
  })
