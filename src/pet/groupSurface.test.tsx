// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { drawFairy } from '../appearance/drawFairy'
import { getFrame } from '../appearance/frame'
import { pets } from '../preview/model'
import { defaults, type Group, type Visual } from '../profiles/model'
import { FloatingPet } from './FloatingPet'

const invoke = vi.hoisted(() => vi.fn())
vi.mock('@tauri-apps/api/core', () => ({ invoke, isTauri: () => true }))
vi.mock('../appearance/drawFairy', () => ({ drawFairy: vi.fn() }))

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('fetch', vi.fn())
  vi.stubGlobal('BroadcastChannel', undefined)
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.clearAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

const advance = (ms: number) => act(() => { vi.advanceTimersByTime(ms) })
// Flush jsdom's zero-delay focus tasks before counting application timers.
function expectTimers(count: number) {
  advance(0)
  expect(vi.getTimerCount()).toBe(count)
}
const member = (index: number) => document.querySelector<HTMLButtonElement>(`[data-member="${index}"]`)!
const toyCount = (kind: string) => document.querySelectorAll('.fairy-' + kind).length
const pick = (index: number, label: string) => {
  fireEvent.contextMenu(member(index))
  fireEvent.click(screen.getByText(label))
}

async function setup(mode: Group['mode'], copies = [1], packId: string | null = null) {
  let visual: Visual = { ...defaults().pets[0]!, group: { mode, copies }, packId }
  let changed!: () => void
  const host = {
    list: async () => [], show: vi.fn(async () => {}), watch: async () => () => {},
    drag: vi.fn(async () => {}), resize: vi.fn(async () => {}), openChat: vi.fn(async () => {}),
    profiles: {
      list: vi.fn(async () => defaults()), visual: async () => visual,
      update: vi.fn(async () => defaults()), recover: async () => defaults(),
      watch: async (callback: () => void) => { changed = callback; return () => {} },
    },
  }
  const ui = render(<FloatingPet pet={pets[0]} host={host} />)
  await act(async () => {})
  return {
    host, ui,
    async change(group: Group) {
      visual = { ...visual, group, revision: visual.revision + 1 }
      await act(async () => changed())
    },
  }
}

it('plays a shared action on the full group and opens only one chat for the selected copy', async () => {
  vi.spyOn(Math, 'random').mockReturnValue(0)
  const { host, ui } = await setup('sync', [1, 0.75])
  expect(screen.getAllByRole('main')).toHaveLength(1)
  expect(screen.getAllByRole('button')).toHaveLength(3)
  expect(member(2).style.width).toBe('123px')
  advance(5000)
  expect(toyCount('ball')).toBe(3)
  pick(1, '吃零食')
  expect(toyCount('ball')).toBe(0)
  expect(toyCount('snack')).toBe(3)
  expect(screen.getByRole('status').textContent).toBe('真好吃！')
  advance(2200)
  expect(toyCount('toy')).toBe(0)
  expect(host.openChat).not.toHaveBeenCalled()
  fireEvent.keyDown(member(2), { key: 'F10', shiftKey: true })
  fireEvent.click(screen.getByText('聊天'))
  expect(document.activeElement).toBe(member(2))
  expect(host.openChat.mock.calls).toEqual([[]])
  pick(1, '收起整组')
  expect(host.show.mock.calls).toEqual([['codex', false]])
  expect(host.profiles.list).not.toHaveBeenCalled()
  expect(host.profiles.update).not.toHaveBeenCalled()
  expect(invoke).not.toHaveBeenCalled()
  expect(fetch).not.toHaveBeenCalled()
  ui.unmount()
  expectTimers(0)
})

it('keeps a free member asleep while another plays randomly, and cancels only the selected action', async () => {
  vi.spyOn(Math, 'random').mockReturnValue(0)
  const { host } = await setup('free')
  pick(0, '打个盹')
  advance(5000)
  expect(member(0).querySelector('.fairy-toy')).toBeNull()
  expect(member(1).querySelector('.fairy-ball')).toBeTruthy()
  pick(1, '吃零食')
  expect(member(1).querySelector('.fairy-snack')).toBeTruthy()
  pick(1, '取消动作')
  expect(screen.getByText('呼噜呼噜…')).toBeTruthy()
  pick(0, '叫醒')
  pick(1, '抛球')
  advance(600)
  pick(0, '吃零食')
  expect(toyCount('toy')).toBe(2)
  advance(2100)
  expect(toyCount('ball')).toBe(0)
  expect(toyCount('snack')).toBe(1)
  advance(100)
  expect(toyCount('toy')).toBe(0)
  expect(host.openChat).not.toHaveBeenCalled()
})

it('cleans up hidden, switched and cancelled groups and refits resized members', async () => {
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  const { host, change } = await setup('free')
  pick(0, '抛球')
  hidden.mockReturnValue(true)
  fireEvent(document, new Event('visibilitychange'))
  expectTimers(0)
  advance(60_000)
  expect(toyCount('toy')).toBe(0)
  hidden.mockReturnValue(false)
  fireEvent(document, new Event('visibilitychange'))
  expectTimers(1)
  pick(1, '打个盹')
  await change({ mode: 'sync', copies: [1] })
  expect(screen.queryByText('呼噜呼噜…')).toBeNull()
  expectTimers(1)
  expect(host.resize).toHaveBeenCalledOnce()
  await change({ mode: 'sync', copies: [1.5] })
  expect(host.resize).toHaveBeenCalledTimes(2)
  expect(member(1).style.width).toBe('246px')
  vi.stubGlobal('innerWidth', 240)
  vi.stubGlobal('innerHeight', 180)
  fireEvent(window, new Event('resize'))
  expect(parseFloat(member(1).style.width)).toBeLessThan(120)
  expect(parseFloat(member(1).style.width)).toBeGreaterThan(parseFloat(member(0).style.width))
  pick(1, '抛球')
  await change({ mode: 'sync', copies: [] })
  expectTimers(0)
  expect(screen.getAllByRole('button')).toHaveLength(1)
  expect(host.resize).toHaveBeenCalledTimes(3)
  advance(60_000)
  expect(toyCount('toy')).toBe(0)
})

function renderer(reduced = false) {
  const preference = Object.assign(new EventTarget(), { matches: reduced })
  vi.stubGlobal('matchMedia', () => preference)
  vi.stubGlobal('CanvasRenderingContext2D', class {})
  vi.stubGlobal('IntersectionObserver', class {
    observe() {}
    disconnect() {}
    takeRecords() { return [] }
  })
  const drawImage = vi.fn()
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    clearRect: vi.fn(), drawImage,
  } as unknown as CanvasRenderingContext2D)
  return { drawImage, preference }
}

it('paints one source per pose, stops all draws when hidden and honors reduced motion', async () => {
  const { drawImage, preference } = renderer()
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  const { ui } = await setup('sync', [1.5, 0.75])
  vi.mocked(drawFairy).mockClear()
  drawImage.mockClear()
  advance(100)
  expect(drawFairy).toHaveBeenCalledOnce()
  expect(drawImage).toHaveBeenCalledTimes(2)
  expect(drawImage.mock.calls[0]![0]).toBe(member(1).querySelector('canvas'))
  hidden.mockReturnValue(true)
  fireEvent(document, new Event('visibilitychange'))
  advance(30_000)
  expect(drawImage).toHaveBeenCalledTimes(2)
  expectTimers(0)
  preference.matches = true
  hidden.mockReturnValue(false)
  fireEvent(document, new Event('visibilitychange'))
  expectTimers(0)
  expect(drawImage).toHaveBeenCalledTimes(4)
  advance(30_000)
  expect(drawImage).toHaveBeenCalledTimes(4)
  expect(toyCount('toy')).toBe(0)
  ui.unmount()
  expectTimers(0)
})

it('shares one decoded pack asset and its touch metadata across differently sized canvases', async () => {
  renderer(true)
  const regions = [{ id: 'body', x: 0, y: 0, width: 1, height: 1 }]
  invoke.mockImplementation(async name => {
    if (name === 'resolve_pack_action') return {
      resolvedAction: 'idle', regions, candidates: [{ assetId: 1, kind: 'still', hasAudio: true }],
    }
    if (name === 'read_pack_still') return btoa('synthetic')
    throw new Error('Unexpected command')
  })
  const close = vi.fn()
  vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 40, height: 20, close })))
  await setup('sync', [1.5], 'local')
  expect(invoke.mock.calls.map(([name]) => name)).toEqual(['resolve_pack_action', 'read_pack_still'])
  expect(close).toHaveBeenCalledOnce()
  for (const canvas of document.querySelectorAll('canvas')) {
    expect(canvas.dataset.aspect).toBe('2')
    expect(JSON.parse(canvas.dataset.regions!)).toEqual(regions)
  }
})

it('keeps a still candidate through revision, maximum source and mode changes while releasing old controls', async () => {
  const { drawImage } = renderer(true)
  const chosen: number[] = []
  const random = vi.spyOn(Math, 'random').mockReturnValue(0)
  invoke.mockImplementation(async (name, args) => {
    if (name === 'resolve_pack_action') return {
      resolvedAction: 'idle', regions: [],
      candidates: [4, 7].map(assetId => ({ assetId, kind: 'still', hasAudio: true })),
    }
    if (name !== 'read_pack_still') throw new Error('no audio or additional commands')
    chosen.push(args.assetId)
    return btoa('synthetic')
  })
  vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 60, height: 60, close: vi.fn() })))
  const { change, ui } = await setup('sync', [0.75], 'local')
  const source = member(0).querySelector('canvas')
  expect(chosen).toEqual([4])
  random.mockReturnValue(.99)
  drawImage.mockClear()
  fireEvent.contextMenu(member(1))
  expect(screen.getByLabelText('关闭快捷菜单')).toBeTruthy()
  await change({ mode: 'sync', copies: [0.75, 0.5] })
  expect(screen.queryByLabelText('关闭快捷菜单')).toBeNull()
  expect(drawImage).toHaveBeenCalledOnce()
  expect(drawImage.mock.calls[0]![0]).toBe(source)
  expect(chosen).toEqual([4])
  await change({ mode: 'free', copies: [1.5] })
  expect(member(1).querySelector('canvas')).toBe(source)
  expect(chosen).toEqual([4, 4])
  await change({ mode: 'sync', copies: [] })
  expect(member(0).querySelector('canvas')).toBe(source)
  expect(chosen).toEqual([4, 4, 4])
  expect(invoke.mock.calls.every(([name]) => ['resolve_pack_action', 'read_pack_still'].includes(name))).toBe(true)
  expect(fetch).not.toHaveBeenCalled()
  ui.unmount()
  expectTimers(0)
})

it('retires a rejected owner and ignores late window and decoded frames after a look change', async () => {
  const initial = { ...defaults().pets[0]!, packId: 'first' }
  let changed!: () => void
  let stale!: (value: Visual) => void
  let finish!: (bitmap: ImageBitmap) => void
  const visual = vi.fn<() => Promise<Visual>>().mockResolvedValue(initial)
  const setMask = vi.fn(async (_rows: number[][]) => {})
  const host = {
    list: async () => [], show: vi.fn(async () => {}), watch: async () => () => {},
    drag: vi.fn(async () => {}), setMask, profiles: {
      list: async () => defaults(), visual, update: async () => defaults(), recover: async () => defaults(),
      watch: async (callback: () => void) => { changed = callback; return () => {} },
    },
  }
  const paint = vi.fn()
  const release = vi.fn()
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    drawImage: paint, clearRect: vi.fn(),
  } as unknown as CanvasRenderingContext2D)
  invoke.mockImplementation(async (name, args) => {
    if (name === 'resolve_pack_action') return { resolvedAction: 'idle', regions: [],
      candidates: [{ kind: 'still', assetId: args.packId === 'first' ? 1 : 2 }] }
    if (name === 'read_pack_still') return btoa('image')
    throw new Error('unrelated IPC')
  })
  vi.stubGlobal('createImageBitmap', vi.fn()
    .mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    .mockResolvedValue({ width: 12, height: 6, close: vi.fn() }))
  const view = render(<FloatingPet pet={pets[0]} host={host} />)
  await act(async () => {})
  visual.mockImplementationOnce(() => new Promise(resolve => { stale = resolve }))
    .mockResolvedValueOnce({ ...initial, packId: 'second', revision: 2 })
  await act(async () => { changed(); changed() })
  const canvas = member(0).querySelector('canvas')!
  expect(getFrame(canvas)?.aspect).toBe(2)
  await act(async () => {
    stale(initial)
    finish({ width: 4, height: 4, close: release } as ImageBitmap)
  })
  expect(release).toHaveBeenCalledOnce()
  expect(paint).toHaveBeenCalledOnce()
  expect(getFrame(canvas)?.aspect).toBe(2)
  visual.mockRejectedValueOnce(new Error('owner inactive'))
  await act(async () => changed())
  expect(getFrame(canvas)).toBeNull()
  expect(view.container.querySelector('canvas')).toBeNull()
  expect(setMask).toHaveBeenLastCalledWith([])
  expect(screen.getByRole('alert').textContent).toBe('无法读取精灵')
  fireEvent.click(screen.getByText('收起'))
  expect(host.show).toHaveBeenCalledWith(pets[0].id, false)
  await act(async () => fireEvent.click(screen.getByText('重试')))
  expect(screen.queryByRole('alert')).toBeNull()
  expect(getFrame(member(0).querySelector('canvas')!)?.aspect).toBe(2)
  view.unmount()
  expect(invoke.mock.calls.every(([name]) =>
    name === 'resolve_pack_action' || name === 'read_pack_still')).toBe(true)
})
