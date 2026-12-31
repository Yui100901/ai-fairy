// @vitest-environment jsdom
import { testPng } from '../appearance/pngFixture'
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
    expect(screen.queryByText(/静态图|精灵图/)).toBeNull()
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
    if (kwargs.action === 'interaction:land-soft') await new Promise(resolve => setTimeout(resolve, 126))
    return native(cmd, kwargs)
  })
  render(<TossPreview pet={owner} />)
  await start()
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
    .map(([, args]) => args.petId)).toEqual('generation' in owner ? [owner.id, owner.id] : [undefined, undefined])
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
    if (delayed && cmd === 'resolve_pack_action') {
      const fallingDelay = lateCollision ? 130 : 100
      await new Promise(resolve => setTimeout(resolve, kwargs.action === 'interaction:falling' ? fallingDelay : 260))
    }
    return native(cmd, kwargs)
  })
  render(<TossPreview pet={pet} />)
  await start()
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
  expect(screen.queryByText(/腾空/)).toBeNull()
})

it.each(['stop', 'hide', 'collapse', 'outfit', 'profile', 'restart'])(
  'revokes pixels and pending action receipts on %s', async mode => {
    const native = invoke.getMockImplementation()!
    let finish!: () => void
    invoke.mockImplementation(async (cmd, kwargs) => {
      if (kwargs.action === 'interaction:falling') await new Promise<void>(resolve => { finish = resolve })
      return native(cmd, kwargs)
    })
    const display = (owner: typeof pet) => <details open><summary>重力与抛掷预设</summary>
      <TossPreview pet={owner} />
    </details>
    const view = render(display(pet))
    await start()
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
