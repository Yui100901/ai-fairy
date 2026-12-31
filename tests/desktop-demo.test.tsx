// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { demoElapsed } from '../src/appearance/demoTime'
import { useScorePlayback } from '../src/play/desktopScore'
import { useDesktopSession, type DemoFrame } from '../src/play/desktopDemo'
import type { Score } from '../src/play/score'
import type { StagePlan } from '../src/play/stagePlan'
import * as catalog from '../src/appearance/catalog'
import type { AtomicAction } from '../src/appearance/actionProtocol'
import { Workbench } from '../src/App'
import { getFrame } from '../src/appearance/frame'
import { FloatingPet } from '../src/pet/FloatingPet'
import { defaults } from '../src/profiles/model'
import { dshPet, pets } from '../src/preview/model'
import { demoAction, openDemo, toggleDemoPet } from './demoHelpers'

vi.mock('../src/appearance/drawFairy', () => ({ drawFairy: vi.fn() }))
const messages: { cue: string; pet: string; frame?: { action: string } }[] = []
const peers = new Set<Bus>()
class Bus {
  constructor(readonly name: string) { peers.add(this) }
  onmessage?: (event: MessageEvent) => void
  postMessage(data: unknown) {
    if (this.name === 'ai-fairy:demo:v1') messages.push(data as typeof messages[number])
    for (const peer of peers) {
      if (peer !== this && peer.name === this.name) peer.onmessage?.(new MessageEvent('message', { data }))
    }
  }
  close() { peers.delete(this) }
}
beforeEach(() => {
  vi.useFakeTimers()
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) { this.open = true },
    close(this: HTMLDialogElement) { this.open = false },
  })
  vi.stubGlobal('BroadcastChannel', Bus)
  vi.stubGlobal('CanvasRenderingContext2D', class {})
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({} as CanvasRenderingContext2D)
})
afterEach(() => {
  cleanup()
  peers.clear()
  messages.length = 0
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.useRealTimers()
})
const advance = (ms: number) => act(() => { vi.advanceTimersByTime(ms) })
const link = () => fireEvent.click(screen.getByRole('checkbox', { name: '联动桌面' }))
const panel = () => screen.getByRole('tabpanel', { name: '动作演示' })
async function setup(trio = false) {
  const host = { list: async () => ['codex', 'antigravity', 'dsh'], watch: async () => vi.fn(), drag: vi.fn(), show: vi.fn() }
  const actors = [...pets, dshPet].map(pet => render(<FloatingPet pet={pet} host={host} />))
  const snapshot = defaults()
  snapshot.pets.push({ ...snapshot.pets[0]!, id: 'dsh', name: '小鲸', appearance: 'dsh' })
  const profiles = { list: async () => snapshot, watch: host.watch, update: vi.fn(), recover: vi.fn(), visual: vi.fn() }
  await act(async () => { render(<Workbench host={trio ? { ...host, profiles } : host} />) })
  return actors.map(({ container, unmount }) => ({
    container, unmount, bubble: () => within(container).getByRole('status').textContent,
    frame: () => getFrame(container.querySelector('canvas')!),
  }))
}

it('requires two ready windows, acknowledges actual painted frames and releases both on interruption', async () => {
  const [a, b, other] = await setup()
  openDemo('星星')
  link()
  expect(within(panel()).getAllByText(/已就绪/)).toHaveLength(2)
  const before = a!.frame()
  demoAction('传纸团')
  expect(a!.bubble()).toBe('接住！')
  expect(a!.frame()).toBeTruthy()
  expect(a!.frame()).not.toBe(before)
  expect(b!.bubble()).toBe('')
  expect(within(panel()).getAllByText(/已播放/)).toHaveLength(1)
  advance(320)
  advance(680)
  expect(b!.bubble()).toBe('接到啦！')
  expect(within(panel()).getAllByText(/已播放/)).toHaveLength(2)
  advance(520)
  expect(b!.bubble()).toBe('还给你！')
  expect(other!.bubble()).toBe('')
  expect(messages.some(m => m.pet === 'dsh')).toBe(false)
  a!.unmount()
  expect(b!.bubble()).toBe('')
  advance(900)
  expect(messages.filter(m => m.cue === 'paint').map(m => m.pet)).toEqual(['codex', 'antigravity', 'antigravity'])
})

it('explains a failed channel and supports a new, explicitly requested round after recovery', async () => {
  const [a] = await setup()
  openDemo('星星')
  vi.stubGlobal('BroadcastChannel', undefined)
  link()
  expect(panel().textContent).toContain('通道不可用')
  demoAction('传纸团')
  expect(a!.bubble()).toBe('')
  demoAction('取消传球')
  advance(860)
  vi.stubGlobal('BroadcastChannel', Bus)
  demoAction('重新检查小窗')
  expect(panel().textContent).toContain('已就绪')
  demoAction('传纸团')
  expect(a!.bubble()).toBe('接住！')
  link()
  expect(a!.bubble()).toBe('')
  advance(3000)
  expect(messages.filter(m => m.cue === 'paint')).toHaveLength(1)
})

it('does not count ready messages or an empty canvas as successful playback', async () => {
  vi.stubGlobal('CanvasRenderingContext2D', undefined)
  const [, b] = await setup()
  openDemo('星星')
  link()
  demoAction('传纸团')
  expect(panel().textContent).toContain('等待小窗首帧')
  advance(320)
  expect(panel().textContent).toContain('未收到上一步画面')
  advance(680)
  expect(b!.bubble()).toBe('')
  expect(messages.filter(m => m.cue === 'paint')).toEqual([])
})

it('mirrors standard and toy takes, supersedes old timers, and keeps nap and touch state local to the cast', async () => {
  const [a, other] = await setup()
  openDemo()
  demoAction('吃零食')
  expect(a!.container.querySelector('.fairy-snack')).toBeNull()
  demoAction('停止演示')
  link()
  const poses = screen.getByRole('combobox', { name: '标准动作' })
  fireEvent.change(poses, { target: { value: 'thinking' } })
  demoAction('开始演示')
  expect(a!.bubble()).toBe('思考')
  advance(1200)
  demoAction('吃零食')
  expect(a!.container.querySelector('.fairy-snack')).toBeTruthy()
  expect(a!.bubble()).toBe('真好吃！')
  advance(1500)
  expect(a!.bubble()).toBe('真好吃！')
  demoAction('停止演示')
  expect(a!.container.querySelector('.fairy-snack')).toBeNull()
  expect(a!.bubble()).toBe('')
  demoAction('打个盹')
  expect(a!.bubble()).toBe('呼噜呼噜…')
  demoAction('叫醒')
  expect(a!.bubble()).toBe('')
  demoAction('摸摸头')
  expect(a!.bubble()).toBe('再摸一下！')
  advance(2300)
  expect(a!.bubble()).toBe('')
  expect(other!.bubble()).toBe('')
  expect(messages.filter(m => m.cue === 'show').map(m => m.frame?.action))
    .toEqual(['thinking', 'playing', 'sleep', 'touched'])
})

it('shows reduced playback per actor and clears the entire cast when either window is occupied', async () => {
  const media = Object.assign(new EventTarget(), { matches: true })
  vi.stubGlobal('matchMedia', () => media)
  const [a, b] = await setup()
  openDemo('星星')
  link()
  demoAction('吃零食')
  expect(a!.container.querySelector('.fairy-snack')).toBeNull()
  expect(within(panel()).getAllByText(/减动静帧/)).toHaveLength(2)
  fireEvent.contextMenu(within(b!.container).getByRole('main'))
  expect(a!.bubble()).toBe('')
  expect(panel().textContent).toContain('正在忙')
  demoAction('同步演示')
  expect(a!.bubble()).toBe('')
  expect(messages.filter(m => m.cue === 'paint')).toHaveLength(2)
})

it('rechecks a published single-actor action, plays it only for its owner and releases it when stopped', async () => {
  const atom: AtomicAction = {
    id: 'core:happy', name: '试演开心', tags: [], entries: ['demo'], durationMs: 900, markers: [],
  }
  vi.spyOn(catalog, 'queryCatalog').mockResolvedValue({ revision: 11, items: [{
    sourceId: 'sample', sourceKind: 'library', version: 2, actionId: atom.id, name: atom.name,
    tags: [], entries: atom.entries, slots: 1, broadcast: false, kind: 'atom', atom,
  }] })
  vi.spyOn(catalog, 'readLibrary').mockResolvedValue({
    format: 'ai-fairy-actions', version: 1, revision: 2, id: 'sample', atoms: [atom], composites: [], rules: [],
  })
  const [a, b] = await setup()
  await act(async () => openDemo())
  link()
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: atom.name } })
  await act(async () => demoAction(atom.name))
  await act(async () => demoAction('开始预演'))
  expect(messages.find(m => m.cue === 'show')).toMatchObject({
    pet: 'codex', frame: { action: 'happy', sourceId: 'sample' },
  })
  expect(a!.frame()).toBeTruthy()
  expect(b!.bubble()).toBe('')
  expect(screen.getByRole('dialog').textContent).toContain('已播放')
  fireEvent.click(screen.getByText('停止预演'))
  expect(messages.at(-1)?.cue).toBe('clear')
})

it('performs clap, comfort and a short play with separate roles and stops both on close', async () => {
  const [a, b] = await setup()
  openDemo('星星')
  await act(async () => {})
  link()
  demoAction('击掌')
  expect(a!.bubble()).toContain('工作完成')
  expect(b!.bubble()).toContain('击个掌')
  demoAction('停止演示')
  demoAction('安慰')
  expect(b!.bubble()).toContain('我陪着你')
  demoAction('停止演示')
  await act(async () => demoAction('双宠小剧场'))
  const dialog = within(screen.getByRole('dialog'))
  await act(async () => { fireEvent.click(dialog.getByText('开始演出')) })
  expect(a!.bubble()).toContain('有你的包裹')
  await act(async () => { fireEvent.click(dialog.getByText('看交接帧')) })
  expect(b!.bubble()).toContain('我来拆开看看')
  expect(dialog.getAllByText(/已暂停/)).toHaveLength(2)
  fireEvent.click(dialog.getByLabelText('关闭小剧场'))
  expect(a!.bubble()).toBe('')
  expect(b!.bubble()).toBe('')
})

it('follows the checked order, seeks without a late beat and restarts the post office with a new lease', async () => {
  const [a, b] = await setup()
  openDemo('星星')
  toggleDemoPet('小白')
  toggleDemoPet('小白')
  await act(async () => {})
  link()
  demoAction('纸飞机回信')
  const dialog = within(screen.getByRole('dialog'))
  const last = (pet: string) => messages.filter(m => m.pet === pet && m.cue === 'show').at(-1)?.frame?.action
  expect(last('antigravity')).toBe('thinking')
  expect(last('codex')).toBe('listening')
  advance(1130)
  expect(last('antigravity')).toBe('playing')
  fireEvent.click(dialog.getByText('暂停'))
  fireEvent.change(dialog.getByRole('slider'), { target: { value: 2250 } })
  expect(last('codex')).toBe('touched')
  advance(2000)
  expect(last('codex')).toBe('touched')
  fireEvent.click(dialog.getByText('继续'))
  advance(950)
  expect(last('codex')).toBe('happy')
  expect(last('antigravity')).toBe('happy')
  fireEvent.click(dialog.getByText('重播'))
  fireEvent.click(dialog.getByText('重播'))
  expect(last('antigravity')).toBe('thinking')
  expect(messages.filter(m => m.cue === 'check')).toHaveLength(6)
  fireEvent.click(dialog.getByText('停止预演'))
  advance(8000)
  expect(a!.bubble()).toBe('')
  expect(b!.bubble()).toBe('')
})

it('hands off one prop across three real surfaces and ends the round when a member goes away', async () => {
  const actors = await setup(true)
  openDemo('星星', '小鲸')
  await act(async () => {})
  link()
  demoAction('星光接力')
  const owners = () => actors.flatMap((actor, i) => actor.container.querySelector('.fairy-star') ? [i] : [])
  expect(owners()).toEqual([0])
  advance(500)
  expect(owners()).toEqual([])
  advance(800)
  expect(owners()).toEqual([1])
  advance(2000)
  expect(owners()).toEqual([2])
  expect(actors.every(a => a.frame())).toBe(true)
  expect(messages.filter(m => m.cue === 'paint').length).toBeGreaterThan(3)
  actors[1]!.unmount()
  expect(owners()).toEqual([])
  advance(2600)
  expect(actors[0]!.bubble()).toBe('')
  expect(actors[2]!.bubble()).toBe('')
})

it('keeps optional partner responses out of a performance but yields to a real work event', async () => {
  const [a, b] = await setup()
  openDemo('星星')
  link()
  demoAction('击掌')
  const bus = new Bus('ai-fairy:reactions:v1')
  const notify = (action: string) => act(() => bus.postMessage({ id: 'codex', revision: 0, action }))
  notify('buddy-comfort')
  expect(a!.bubble()).toContain('工作完成')
  expect(b!.bubble()).toContain('击个掌')
  notify('work-busy')
  expect(a!.bubble()).toContain('工作进行中')
  expect(b!.bubble()).toBe('')
  expect(panel().textContent).toContain('正在忙')
  bus.close()
})

function heldSteps(lag: number, omit = false) {
  const cast = defaults().pets.slice(0, 2).map(p => ({ ...p, packId: 'synthetic' }))
  const step = (slot: number, id: string, atMs: number, durationMs: number) =>
    ({ id, slot, atMs, durationMs, action: 'test:wave', kind: 'body' } as const)
  const bodies = [step(0, 'a', 0, 5550), step(1, 'b', 800, 900), step(1, 'same', 1700, 1600),
    step(1, 'last', 4360, 1150)]
  const score: Score = {
    title: 'synthetic', duration: 5550, actions: [new Map(), new Map()], lines: {},
    steps: [...bodies, { id: 'text', atMs: 5350, durationMs: 160, kind: 'dialogue', slot: 1, text: 'a' }],
  }
  const plan: StagePlan = {
    flights: [], props: [], parts: cast.map((_, slot) => ({
      slot, packId: 'synthetic', cues: bodies.filter(b => b.slot === slot).map(b => ({
        stepId: b.id, atMs: b.atMs, action: b.action, timing: { durationMs: b.durationMs, markers: [] },
        media: { kind: 'strip', candidate: 0, asset: { assetId: 1, kind: 'strip', frameCount: 12, fps: 10,
          perStrip: 4, hasAudio: false, hasPoster: false } },
      })),
    })),
  }
  const peer = new Bus('ai-fairy:demo:v1')
  const sends: { pet: string; cue: string; frame?: DemoFrame; seq: number; round: string }[] = []
  peer.onmessage = ({ data }) => {
    if (data.cue === 'check' || data.cue === 'probe') peer.postMessage({ ...data, cue: 'ready' })
    if (data.cue === 'keep') peer.postMessage({ ...data, cue: 'alive' })
    if (data.cue === 'show' || data.cue === 'decorate') sends.push(data)
    if (data.cue === 'show' && !(omit && data.frame.beat === 'last')) {
      window.setTimeout(() => peer.postMessage({ ...data, cue: 'paint' }), lag)
    }
  }
  const hook = renderHook(({ ms, round }) => {
    const { player, notices } = useDesktopSession(cast, cast.map(p => p.id), true)
    useScorePlayback(player, cast, score, ms, true, round, true, plan)
    return notices
  }, { initialProps: { ms: 0, round: 1 } })
  let at = 0
  function tick(ms: number, round = 1) {
    advance(Math.max(0, ms - at))
    hook.rerender({ ms, round })
    at = ms
  }
  tick(450)
  const preparation = sends.find(s => s.pet === 'antigravity' && s.cue === 'show')!.frame!
  expect(preparation.paused).toBe(false)
  expect(demoElapsed(preparation.time!)).toBe(0)
  tick(800)
  tick(1250)
  const playing = sends.find(s => s.frame?.beat === 'b')!.frame!
  expect(demoElapsed(playing.time!)).toBe(450)
  for (const ms of [1700, 3300, 4360, 5350, 5509]) tick(ms)
  return { tick, peer, sends: () => sends.filter(s => s.pet === 'antigravity'),
    status: () => hook.result.current.antigravity }
}

it.each([30, 45, 80].flatMap(ms => [[ms, true], [ms, false]] as const))(
  'keeps the painted beat through a 40ms hold with %i ms lag (sample tail %s)', (lag, tail) => {
    const app = heldSteps(lag)
    if (tail) app.tick(5510)
    app.tick(5550)
    const shows = app.sends().filter(s => s.cue === 'show')
    expect(shows.map(s => s.frame?.beat)).toEqual([undefined, 'b', 'same', 'last'])
    expect(new Set(shows.map(s => s.seq)).size).toBe(4)
    expect(app.sends().at(-1)?.cue).toBe('decorate')
    expect(app.sends().at(-1)?.frame?.roll).toBe(shows.at(-1)?.frame?.roll)
    expect(app.status()).toBe('已播放 · 首帧 ' + lag + ' ms')
  })

it('still rejects a missing last paint and a stale acknowledgement on replay', () => {
  const app = heldSteps(45, true)
  const old = app.sends().filter(s => s.cue === 'show').at(-1)!
  app.tick(5510)
  app.tick(5550)
  expect(app.status()).toBe('未确认播放')
  app.tick(4360, 2)
  act(() => app.peer.postMessage({ ...old, cue: 'paint', seq: app.sends().at(-1)!.seq }))
  app.tick(5550, 2)
  expect(app.status()).toBe('未确认播放')
})
