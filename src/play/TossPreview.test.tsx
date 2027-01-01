// @vitest-environment jsdom
import { tossWaitMs } from '../appearance/tossImages'
import { testPng } from '../appearance/pngFixture'
import drops from '../../tests/fixtures/toss-first-paint.json'
import type { ComponentProps, ReactNode } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { getFrame, paintGeneration } from '../appearance/frame'
import { defaults } from '../profiles/model'
import { defaultDialogue, type Work } from '../studio/model'
import { ActionDemo } from './ActionDemo'
import { TossPreview } from './TossPreview'

const invoke = vi.hoisted(() => vi.fn())
vi.mock('@tauri-apps/api/core', () => ({ invoke, isTauri: () => true }))
vi.mock('./DemoLibrary', () => ({
  useDemoDirectory: () => ({ snapshot: { items: [], revision: 1 } }),
  DemoLibrary: ({ children }: { children: ReactNode }) => <>{children}</>,
}))
const pet = { ...defaults().pets[0]!, packId: 'sample' }
const tick = async (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
const start = async () => act(async () => { fireEvent.click(screen.getByText('开始试抛')) })
const stages = [[0, 'airborne'], [170, 'falling'], [580, 'collision'], [830, 'falling'], [1070, 'land-hard']] as const
function snapshot(requestId: number, side = 'bounce', speed = 950) {
  const stamp = { requestId, schema: 1 }
  if (!speed) return { ...stamp, points: [[0, 0, 340], [980, 0, 0]], spin: 0, ms: 980, walls: [],
    stages: [[0, 'falling'], [980, 'land-soft']], reference: null }
  const walls = [{ atMs: 580, right: true, incoming: 950, outgoing: side === 'bounce' ? -476.58 : 0 }]
  if (side !== 'bounce') return { ...stamp, walls, spin: 0, ms: 580, points: [[0, 0, 340], [580, 550, 176]],
    stages: [[0, 'airborne'], [170, 'falling'], [580, side]], reference: null }
  return { ...stamp, stages, walls, spin: 360, ms: 1070,
    points: [[0, 0, 340], [580, 550, 175], [1070, 395, 0]], reference: { outgoing: -304, ms: 1070, x: 453 } }
}
const requests = () => invoke.mock.calls.filter(([cmd]) => cmd === 'resolve_pack_action').map(([, arg]) => arg.action)
const current = () => getFrame(document.querySelector('canvas')!)?.interaction

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('fetch', vi.fn())
  vi.stubGlobal('createImageBitmap', async () => ({ width: 200, height: 100, close() {} }))
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    clearRect() {}, drawImage() {}, getImageData() { return { width: 1, height: 1, data: [0, 0, 0, 255] } },
  } as unknown as CanvasRenderingContext2D)
  invoke.mockImplementation(async (cmd, { action, request }) => {
    if (cmd === 'rehearse_toss') return snapshot(request.requestId, request.side, request.speed)
    if (cmd === 'read_pack_strip') return testPng('strip', 2)
    if (cmd === 'read_pack_still') return testPng('still')
    if (cmd !== 'resolve_pack_action') throw Error(cmd)
    const hard = action === 'interaction:land-hard'
    const exact = hard || action === 'interaction:land-soft'
    return {
      requestedAction: action, resolvedAction: exact ? action : 'core:idle',
      reason: exact ? undefined : '缺少专用图', regions: [], idleStillId: 1, posterAvailable: false,
      candidates: [hard ? { assetId: 2, kind: 'strip', frameCount: 2, fps: 10, perStrip: 2,
        cut: { mode: 'once', markers: [{ id: 'ground', x: .5, y: .8, atMs: 0 }] } } :
        { assetId: 1, kind: 'still', frameCount: 1 }],
    }
  })
})
afterEach(() => {
  const other = invoke.mock.calls.filter(([cmd]) => !['rehearse_toss', 'resolve_pack_action', 'read_pack_still', 'read_pack_strip'].includes(cmd))
  expect(other).toEqual([])
  expect(fetch).not.toHaveBeenCalled()
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  invoke.mockReset()
})

// Recreate the gap measured by the Windows preview probe. A WebView erases
// its canvas even when assigning the same width. jsdom does not model pixels.
function watchPicture() {
  const canvas = document.querySelector('canvas')!
  const ctx = canvas.getContext('2d')!
  const erase = vi.spyOn(canvas, 'width', 'set')
  const clear = vi.spyOn(ctx, 'clearRect')
  const draw = vi.spyOn(ctx, 'drawImage')
  const first = getFrame(canvas)!
  expect(paintGeneration(first)).toBeDefined()
  function held() {
    expect(erase).not.toHaveBeenCalled()
    expect(clear).not.toHaveBeenCalled()
    expect(draw).not.toHaveBeenCalled()
    expect(getFrame(canvas)).toBeNull()
    expect(paintGeneration(first)).toBeUndefined()
    expect(canvas.dataset.aspect).toBeUndefined()
    expect(screen.queryByText(/静态图|精灵图/, { selector: '.toss-preview > small' })).toBeNull()
  }
  return { canvas, held, erase, draw }
}

const work: Work = { id: 'draft', name: '试抛', appearance: 'codex', scale: 1, packId: pet.packId,
  shortcuts: [], dialogue: defaultDialogue() }

it.each([pet, work])('keeps the last picture while $id waits 126 ms for a soft landing', async owner => {
  const native = invoke.getMockImplementation()!
  invoke.mockImplementation(async (cmd, kwargs) => {
    if (cmd === 'rehearse_toss') return {
      ...snapshot(kwargs.request.requestId, 'bounce', 0), ms: 130,
      points: [[0, 0, 20], [130, 0, 0]], stages: [[0, 'falling'], [130, 'land-soft']],
    }
    if (kwargs.action === 'interaction:land-soft') {
      await new Promise(resolve => setTimeout(resolve, performance.now() < tossWaitMs ? tossWaitMs + 200 : 126))
    }
    return native(cmd, kwargs)
  })
  render(<TossPreview pet={owner} />)
  await start()
  await tick(tossWaitMs)
  expect(screen.getByText(/轻落地 · 准备超时/)).toBeTruthy()
  await tick(110)
  const sample = watchPicture()
  expect(current()?.request).toBe('interaction:falling')
  await tick(40)
  expect(screen.getByText(/轻轻落地 · 轨迹时长 130/)).toBeTruthy()
  sample.held()
  await tick(125)
  sample.held()
  await tick(10)
  expect(current()?.request).toBe('interaction:land-soft')
  expect(screen.getByText('轻落地 · 静态图')).toBeTruthy()
  expect(sample.draw).toHaveBeenCalledOnce()
  expect(invoke.mock.calls.filter(([cmd]) => cmd === 'resolve_pack_action')
    .map(([, args]) => args.petId)).toEqual('generation' in owner ? [owner.id, owner.id, owner.id] : [undefined, undefined, undefined])
})

it.each([false, true])('ignores superseded loads with a delayed collision = %s', async lateCollision => {
  const native = invoke.getMockImplementation()!
  let delayed = false
  invoke.mockImplementation(async (cmd, kwargs) => {
    if (cmd === 'rehearse_toss') return {
      ...snapshot(kwargs.request.requestId), ms: 1150,
      points: [[0, 0, 340], [720, 550, 200], [1150, 400, 0]],
      stages: [[0, 'falling'], [720, 'collision'], [820, 'airborne'], [940, 'falling'], [1150, 'land-hard']],
    }
    // Exceed the preparation budget for the affected stages, preserving
    // the original #695 handoff timings once playback has actually started.
    if (cmd === 'resolve_pack_action' && performance.now() < tossWaitMs &&
      (kwargs.action === 'interaction:airborne' || (lateCollision && kwargs.action === 'interaction:collision')
        || (kwargs.action === 'interaction:falling' && requests().filter(a => a === kwargs.action).length > 1))) {
      await new Promise(resolve => setTimeout(resolve, tossWaitMs + 900))
    }
    if (delayed && cmd === 'resolve_pack_action') {
      const fallingDelay = lateCollision ? 130 : 100
      await new Promise(resolve => setTimeout(resolve, kwargs.action === 'interaction:falling' ? fallingDelay : 260))
    }
    return native(cmd, kwargs)
  })
  render(<TossPreview pet={pet} />)
  await start()
  await tick(tossWaitMs)
  // The two captures had a 217 ms gap after collision, and a 350 ms
  // gap when even the collision asset arrived after the next action.
  await tick(lateCollision ? 680 : 740)
  expect(current()?.request).toBe(lateCollision ? 'interaction:falling' : 'interaction:collision')
  const sample = watchPicture()
  delayed = true
  if (lateCollision) {
    await tick(60)
    sample.held()
  }
  await tick(100)
  sample.held()
  await tick(120)
  expect(requests().slice(-2)).toEqual(['interaction:airborne', 'interaction:falling'])
  await tick(lateCollision ? 129 : 97)
  sample.held()
  await tick(55)
  expect(sample.draw).toHaveBeenCalledOnce()
  expect(current()?.request).toBe('interaction:falling')
  expect(screen.queryByText(/腾空/, { selector: '.toss-preview > small:not([role])' })).toBeNull()
})

it.each(['stop', 'hide', 'collapse', 'outfit', 'profile', 'restart'])(
  'revokes pixels and pending action receipts on %s', async mode => {
    const native = invoke.getMockImplementation()!
    let finish!: () => void
    invoke.mockImplementation(async (cmd, kwargs) => {
      if (kwargs.action === 'interaction:falling' && performance.now() < tossWaitMs) {
        await new Promise(resolve => setTimeout(resolve, tossWaitMs + 180))
      } else if (kwargs.action === 'interaction:falling' && !finish) {
        await new Promise<void>(resolve => { finish = resolve })
      }
      return native(cmd, kwargs)
    })
    const display = (owner: typeof pet) => <details open><summary>重力与抛掷预设</summary>
      <TossPreview pet={owner} />
    </details>
    const view = render(display(pet))
    await start()
    await tick(tossWaitMs)
    await tick(80)
    const sample = watchPicture()
    await tick(110)
    sample.held()
    switch (mode) {
      case 'stop': fireEvent.click(screen.getByText('停止试抛')); break
      case 'hide':
        vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
        fireEvent(document, new Event('visibilitychange'))
        break
      case 'collapse': {
        const panel = view.container.querySelector('details')!
        panel.open = false
        fireEvent(panel, new Event('toggle'))
        break
      }
      case 'outfit': view.rerender(display({ ...pet, packId: 'new' })); break
      case 'profile': view.rerender(display({ ...pet, revision: pet.revision + 1 })); break
      case 'restart': await start(); break
    }
    expect(sample.erase).toHaveBeenCalledOnce()
    expect(sample.canvas.isConnected).toBe(false)
    const draws = sample.draw.mock.calls.length
    await act(async () => finish())
    await tick(40)
    expect(sample.draw).toHaveBeenCalledTimes(draws)
    expect(getFrame(sample.canvas)).toBeNull()
    if (mode === 'restart') expect(current()?.request).toBe('interaction:airborne')
    else expect(view.container.querySelector('canvas')).toBeNull()
  },
)

it('uses actual direction, collision, final impact and one hard-landing follow-up', async () => {
  const end = 1070
  render(<TossPreview pet={pet} />)
  await start()
  for (const phase of ['airborne', 'falling', 'collision', 'land-hard']) {
    const at = stages.find(([, id]) => id === phase)![0]
    await tick(at + 24 - performance.now())
    expect(current()?.request).toBe('interaction:' + phase)
  }
  expect(current()?.markers?.[0]?.id).toBe('ground')
  expect(screen.getByText('重落地 · 精灵图')).toBeTruthy()
  await tick(210)
  expect(current()?.markers).toBeUndefined()
  expect(screen.getByText('重落地 → 待机 · 静态图 · 动作播放完毕')).toBeTruthy()
  expect(requests().filter(id => id === 'interaction:land-hard')).toHaveLength(1)
  await tick(end + 330 - performance.now())
  expect(current()?.request).toBe('interaction:dizzy')
  expect(screen.getByText('眩晕 → 待机 · 静态图 · 缺少专用图')).toBeTruthy()
  await start()
  await tick(40)
  expect(current()?.request).toBe('interaction:airborne')
  fireEvent.click(screen.getByText('停止试抛'))
  const count = requests().length
  await tick(3000)
  expect(requests()).toHaveLength(count)
  expect(document.querySelector('canvas')).toBeNull()
})

it('drops without a false ascent, shows a soft static result and cancels when hidden', async () => {
  render(<TossPreview pet={pet} />)
  fireEvent.change(screen.getByLabelText('试抛预设'), { target: { value: 'glide' } })
  fireEvent.change(screen.getByLabelText(/水平初速/), { target: { value: '0' } })
  await start()
  await tick(60)
  expect(current()?.request).toBe('interaction:falling')
  expect(screen.getByText(/下坠 · 轨迹时长/)).toBeTruthy()
  await tick(2000)
  expect(screen.getByText('轻落地 · 静态图')).toBeTruthy()
  await start()
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
  fireEvent(document, new Event('visibilitychange'))
  expect(document.querySelector('canvas')).toBeNull()
})

it('repeats reduced-motion landings without playing the trajectory or dizziness', async () => {
  render(<TossPreview pet={pet} still />)
  await start()
  await tick(2000)
  await start()
  await tick(2000)
  expect(requests()).toEqual(['interaction:land-hard', 'interaction:land-hard'])
  expect(screen.getByText('重落地 · 静态图 · 已开启减动')).toBeTruthy()
})

it.each(['left', 'right'] as const)('shows the actual %s edge result locally, even when linked', async side => {
  const begin = vi.fn()
  const props = {
    pets: [pet], selection: { cast: [pet] }, previews: { [pet.id]: { state: { remaining: 90 }, pose: 'idle' } },
    paper: { cue: () => undefined }, link: { active: true, paused: [], notices: {}, player: { current: { begin } } },
    work: { targets: {} }, cues: {}, effects: {},
  } as unknown as ComponentProps<typeof ActionDemo>
  render(<ActionDemo {...props} />)
  fireEvent.change(screen.getByLabelText('探头预演侧边'), { target: { value: side } })
  fireEvent.click(screen.getByText('贴边与探头预演'))
  for (const phase of ['hide', 'peek', 'show']) {
    await tick(1050)
    expect(current()?.request).toBe('interaction:edge-' + phase + '-' + side)
    expect(document.querySelector('.demo-result')?.textContent).toContain('→ 待机 · 静态图 · 缺少专用图')
  }
  fireEvent.click(screen.getByText('停止演示'))
  await tick(3000)
  expect(document.querySelector('.demo-result')).toBeNull()
  expect(begin).not.toHaveBeenCalled()
})

it('shows signed restitution and a local peek without inventing a landing', async () => {
  render(<TossPreview pet={pet} still />)
  await start()
  await tick(50)
  expect(screen.getByText(/水平速度 950 → -477/).textContent).toContain('固定 32% 对照 -304')
  fireEvent.change(screen.getByLabelText('试抛侧碰'), { target: { value: 'peek' } })
  await start()
  await tick(50)
  expect(screen.getByText(/躲进侧边 · 轨迹时长/)).toBeTruthy()
  expect(requests().at(-1)).toBe('interaction:edge-peek-right')
  fireEvent.change(screen.getByLabelText('试抛侧碰'), { target: { value: 'stop' } })
  await start()
  await tick(50)
  expect(screen.getByText(/碰边即停 · 轨迹时长/)).toBeTruthy()
  expect(requests().filter(id => id.startsWith('interaction:land-'))).toHaveLength(1)
})

it('drops pending replies on stop, swap or hide without replaying the command on each frame', async () => {
  const view = render(<TossPreview pet={pet} />)
  for (const mode of ['stop', 'swap', 'hide']) {
    let resolve!: () => void
    invoke.mockImplementationOnce(async (_cmd, { request }) =>
      new Promise(done => { resolve = () => done(snapshot(request.requestId)) }))
    await start()
    if (mode === 'stop') fireEvent.click(screen.getByText('停止试抛'))
    if (mode === 'swap') view.rerender(<TossPreview pet={{ ...pet, generation: pet.generation + 1 }} />)
    if (mode === 'hide') {
      vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
      fireEvent(document, new Event('visibilitychange'))
    }
    await act(async () => resolve())
    await tick(3000)
    expect(document.querySelector('canvas')).toBeNull()
  }
  expect(invoke).toHaveBeenCalledTimes(3)
})

it('uses the selected original’s saved physics without writing draft overrides back or carrying them across pets', () => {
  const preferences = { physics: 'heavy', sideImpact: 'peek' } as const
  const { rerender } = render(<TossPreview pet={pet} preferences={preferences} />)
  const preset = () => screen.getByLabelText<HTMLSelectElement>('试抛预设')
  const side = () => screen.getByLabelText<HTMLSelectElement>('试抛侧碰')
  expect([preset().value, side().value]).toEqual(['heavy', 'peek'])
  fireEvent.change(preset(), { target: { value: 'spring' } })
  fireEvent.change(side(), { target: { value: 'stop' } })
  expect(preferences).toEqual({ physics: 'heavy', sideImpact: 'peek' })
  rerender(<TossPreview pet={defaults().pets[1]!} />)
  expect([preset().value, side().value]).toEqual(['normal', 'bounce'])
  expect(invoke).not.toHaveBeenCalled()
})

const rows = (round: number) => Array.from(document.querySelectorAll<HTMLElement>(
  '[data-toss-round="' + round + '"] [data-toss-phase]'))

// These are the native 600px and 20px trajectories, not recalculations of
// their impacts. Both actors use synthetic assets with different IDs.
it.each([0, 1])('prepares and actually paints cold and repeated high/low drops for actor %i', async slot => {
  const owner = { ...defaults().pets[slot]!, packId: 'synthetic-' + slot }
  const actions = ['falling', 'collision', 'airborne', 'land-hard', 'land-soft', 'dizzy']
  const draw = vi.fn()
  const close = vi.fn()
  vi.stubGlobal('createImageBitmap', async () => ({ width: 200, height: 100, close }))
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    clearRect() {}, drawImage: draw,
  } as unknown as CanvasRenderingContext2D)
  let cold = true
  invoke.mockImplementation(async (cmd, args) => {
    if (cmd === 'rehearse_toss') {
      expect(args.request).toMatchObject({ speed: 0, side: 'bounce', preset: 'normal' })
      const drop = drops.find(x => x.height === args.request.height)!
      return { ...drop.plan, requestId: args.request.requestId }
    }
    expect(args.packId).toBe(owner.packId)
    if (cmd === 'resolve_pack_action') {
      const key = args.action.slice('interaction:'.length)
      expect(args).toMatchObject({ petId: owner.id, sourceId: 'builtin' })
      expect(actions).toContain(key)
      return { requestedAction: args.action, resolvedAction: args.action, regions: [], catalogRevision: 17,
        candidates: [{ assetId: 100 * slot + actions.indexOf(key), kind: 'strip', frameCount: 4, perStrip: 2,
          fps: 10, cut: { firstFrame: 2, lastFrame: 3, mode: 'loop', markers: [] } }] }
    }
    expect(cmd).toBe('read_pack_strip')
    expect(args).toMatchObject({ catalogRevision: 17, index: 1 })
    if (cold && [1, 2].includes(args.assetId % 100)) await new Promise(resolve => setTimeout(resolve, 260))
    return testPng('strip', 2)
  })
  render(<TossPreview pet={owner} />)
  fireEvent.change(screen.getByLabelText(/水平初速/), { target: { value: '0' } })
  let round = 0
  let total = 0
  for (const { height, plan } of drops) {
    fireEvent.change(screen.getByLabelText(/起始高度/), { target: { value: String(height) } })
    const timeline = [...plan.stages]
    if (height === 600) timeline.push([plan.ms + 300, 'dizzy'])
    for (const repeated of [false, true]) {
      round++
      cold = !repeated
      await start()
      if (cold && height === 600) {
        expect(screen.getByText(/正在准备试抛动作/)).toBeTruthy()
        await tick(259)
        expect(document.querySelector('canvas')).toBeNull()
        expect(draw).not.toHaveBeenCalled()
        await tick(1)
      }
      const startMs = performance.now()
      for (const [i, [at, phase]] of timeline.entries()) {
        await tick(startMs + Number(at) + 20 - performance.now())
        const action = 'interaction:' + phase
        expect(current()).toMatchObject({ request: action, selected: action, media: '精灵图' })
        const row = rows(round)[i]!
        expect(row.dataset.tossPhase).toBe(action)
        const delayed = cold && height === 600 && i > 0
        expect(row.dataset.readyMs).toBe(delayed ? '260' : '0')
        expect(Number(row.dataset.paintMs)).toBeGreaterThanOrEqual(Number(at))
        expect(Number(row.dataset.paintMs)).toBeLessThanOrEqual(Number(at) + 20)
        expect(row.dataset.receipt).toBe(action + ' · 精灵图')
        expect(row.textContent).toContain(at + '–' + (timeline[i + 1]?.[0] ?? '停留'))
      }
      if (repeated) {
        expect(rows(round - 1)).toHaveLength(timeline.length)
        expect(rows(round - 1).every(row => !!row.dataset.receipt)).toBe(true)
      }
      total += timeline.length
      expect(requests()).toHaveLength(total)
      expect(invoke.mock.calls.filter(([cmd]) => cmd === 'read_pack_strip')).toHaveLength(total)
    }
  }
  fireEvent.click(screen.getByText('停止试抛'))
  expect(close).toHaveBeenCalledTimes(total)
  expect(document.querySelector('canvas')).toBeNull()
  expect(document.querySelector('[data-toss-round]')).toBeNull()
})

it.each(['stop', 'switch', 'hide', 'restart', 'unmount'])('disposes unclaimed and late decodes during preparation on %s', async mode => {
  const old = vi.fn()
  let pending = true
  let count = 0
  const finish: (() => void)[] = []
  vi.stubGlobal('createImageBitmap', async () => {
    const close = pending ? old : vi.fn()
    if (pending && count++ > 0) await new Promise<void>(resolve => finish.push(resolve))
    return { width: 200, height: 100, close }
  })
  const view = render(<TossPreview pet={pet} />)
  await start()
  expect(screen.getByText(/正在准备试抛动作/)).toBeTruthy()
  expect(document.querySelector('canvas')).toBeNull()
  expect(finish).toHaveLength(2)
  const calls = requests().length
  pending = false
  switch (mode) {
    case 'stop': fireEvent.click(screen.getByText('停止试抛')); break
    case 'switch': view.rerender(<TossPreview pet={{ ...defaults().pets[1]!, packId: pet.packId }} />); break
    case 'hide':
      vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
      fireEvent(document, new Event('visibilitychange'))
      break
    case 'restart': await start(); break
    case 'unmount': view.unmount(); break
  }
  expect(old).toHaveBeenCalledOnce()
  await act(async () => finish.forEach(done => done()))
  await tick(tossWaitMs + 50)
  expect(old).toHaveBeenCalledTimes(3)
  expect(rows(1)).toHaveLength(0)
  if (mode === 'restart') expect(current()?.request).toBe('interaction:collision')
  else {
    expect(requests()).toHaveLength(calls)
    expect(document.querySelector('canvas')).toBeNull()
  }
})

it('distinguishes a decoded fallback from a late strip and never signs the held image', async () => {
  const native = invoke.getMockImplementation()!
  let reads = 0
  invoke.mockImplementation(async (cmd, args) => {
    if (cmd === 'read_pack_strip') {
      reads++
      if (reads === 1) await new Promise(resolve => setTimeout(resolve, tossWaitMs + 1150))
      else await new Promise(resolve => setTimeout(resolve, 350))
    }
    return native(cmd, args)
  })
  render(<TossPreview pet={pet} />)
  await start()
  await tick(tossWaitMs)
  expect(screen.getByText(/重落地 · 准备超时/).textContent).toContain('碰撞 · 缺少专用图，回退图就绪')
  expect(screen.getByText(/重落地 · 准备超时/).textContent).toContain('重落地 · 准备超时')
  await tick(600)
  expect(rows(1)[2]?.dataset.receipt).toContain('core:idle')
  const sample = watchPicture()
  await tick(500)
  sample.held()
  await tick(100)
  sample.held()
  expect(rows(1)[4]?.dataset.paintMs).toBeUndefined()
  expect(rows(1)[4]?.dataset.receipt).toBeUndefined()
  await tick(200)
  expect(current()?.request).toBe('interaction:dizzy')
  await tick(100)
  expect(rows(1)[4]?.dataset.receipt).toBeUndefined()
  expect(sample.draw).toHaveBeenCalledOnce()
})

it('repaints the second descent even when one long frame skips the entire bounce', async () => {
  const native = invoke.getMockImplementation()!
  invoke.mockImplementation(async (cmd, args) => cmd === 'rehearse_toss'
    ? { ...drops[0]!.plan, requestId: args.request.requestId } : native(cmd, args))
  render(<TossPreview pet={pet} />)
  await start()
  const sample = watchPicture()
  await tick(1000)
  expect(sample.draw).toHaveBeenCalledOnce()
  expect(rows(1).slice(0, 4).map(r => !!r.dataset.receipt)).toEqual([true, false, false, true])
  expect(current()?.request).toBe('interaction:falling')
})
