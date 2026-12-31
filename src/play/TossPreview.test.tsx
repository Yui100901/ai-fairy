// @vitest-environment jsdom
import type { ComponentProps, ReactNode } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { getFrame } from '../appearance/frame'
import { defaults } from '../profiles/model'
import { ActionDemo } from './ActionDemo'
import { rehearse, TossPreview } from './TossPreview'

const invoke = vi.hoisted(() => vi.fn())
vi.mock('@tauri-apps/api/core', () => ({ invoke, isTauri: () => true }))
vi.mock('./DemoLibrary', () => ({
  useDemoDirectory: () => ({ snapshot: { items: [], revision: 1 } }),
  DemoLibrary: ({ children }: { children: ReactNode }) => <>{children}</>,
}))
const pet = { ...defaults().pets[0]!, packId: 'sample' }
const tick = async (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
const start = () => fireEvent.click(screen.getByText('开始试抛'))
const requests = () => invoke.mock.calls.filter(([cmd]) => cmd === 'resolve_pack_action').map(([, arg]) => arg.action)
const current = () => getFrame(document.querySelector('canvas')!)?.interaction

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('fetch', vi.fn())
  vi.stubGlobal('createImageBitmap', async () => ({ width: 200, height: 100, close() {} }))
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    clearRect() {}, drawImage() {}, getImageData() { return { width: 1, height: 1, data: [0, 0, 0, 255] } },
  } as unknown as CanvasRenderingContext2D)
  invoke.mockImplementation(async (cmd, { action }) => {
    if (cmd === 'read_pack_strip') return { png: btoa('strip'), frames: 2 }
    if (cmd === 'read_pack_still') return btoa('still')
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
  const other = invoke.mock.calls.filter(([cmd]) => !['resolve_pack_action', 'read_pack_still', 'read_pack_strip'].includes(cmd))
  expect(other).toEqual([])
  expect(fetch).not.toHaveBeenCalled()
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  invoke.mockReset()
})

it('uses actual direction, collision, final impact and one hard-landing follow-up', async () => {
  const frames = rehearse('normal', 950, 340)
  expect(frames.filter(frame => frame.phase === 'land-hard')).toHaveLength(1)
  const end = (frames.length - 1) * 10
  render(<TossPreview pet={pet} />)
  start()
  for (const phase of ['airborne', 'falling', 'collision', 'land-hard']) {
    const at = frames.findIndex(f => f.phase === phase) * 10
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
  start()
  await tick(40)
  expect(current()?.request).toBe('interaction:airborne')
  fireEvent.click(screen.getByText('停止试抛'))
  const count = requests().length
  await tick(3000)
  expect(requests()).toHaveLength(count)
  expect(document.querySelector('canvas')).toBeNull()
})

it('drops without a false ascent, shows a soft static result and cancels when hidden', async () => {
  const route = rehearse('glide', 0, 340)
  expect(route.slice(1, -1).every(f => f.phase === 'falling')).toBe(true)
  render(<TossPreview pet={pet} />)
  fireEvent.change(screen.getByLabelText('试抛预设'), { target: { value: 'glide' } })
  fireEvent.change(screen.getByLabelText(/水平初速/), { target: { value: '0' } })
  start()
  await tick(60)
  expect(current()?.request).toBe('interaction:falling')
  expect(screen.getByText(/下坠 · 轨迹时长/)).toBeTruthy()
  await tick(2000)
  expect(screen.getByText('轻落地 · 静态图')).toBeTruthy()
  start()
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
  fireEvent(document, new Event('visibilitychange'))
  expect(document.querySelector('canvas')).toBeNull()
})

it('repeats reduced-motion landings without playing the trajectory or dizziness', async () => {
  render(<TossPreview pet={pet} still />)
  start()
  await tick(2000)
  start()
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
  start()
  await tick(50)
  expect(screen.getByText(/水平速度 950 → -477/).textContent).toContain('固定 32% 对照 -304')
  fireEvent.change(screen.getByLabelText('试抛侧碰'), { target: { value: 'peek' } })
  start()
  await tick(50)
  expect(screen.getByText(/躲进侧边 · 轨迹时长/)).toBeTruthy()
  expect(requests().at(-1)).toBe('interaction:edge-peek-right')
  fireEvent.change(screen.getByLabelText('试抛侧碰'), { target: { value: 'stop' } })
  start()
  await tick(50)
  expect(screen.getByText(/碰边即停 · 轨迹时长/)).toBeTruthy()
  expect(requests().filter(id => id.startsWith('interaction:land-'))).toHaveLength(1)
})
