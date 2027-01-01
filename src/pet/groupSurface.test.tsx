// @vitest-environment jsdom
import { testPng } from '../appearance/pngFixture'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { drawFairy } from '../appearance/drawFairy'
import { getFrame, setFrame } from '../appearance/frame'
import type { Desktop } from '../desktop'
import type { MemberDrag } from './memberPlacement'
import { autoView } from '../appearance/model3d'
import { pets } from '../preview/model'
import { defaults, type Group, type Visual } from '../profiles/model'
import { FloatingPet } from './FloatingPet'
import { pageEnvironment, RuntimeEnvironment } from '../runtime/environment'

const invoke = vi.hoisted(() => vi.fn())
const openScene = vi.hoisted(() => vi.fn())
vi.mock('../appearance/three', () => ({ openScene }))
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
  openScene.mockReset()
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

async function setup(mode: Group['mode'], copies = [1], packId: string | null = null,
  modelSettings?: Visual['modelSettings'], extra?: Pick<Desktop, 'status' | 'placeMembers' | 'interaction'>) {
  let visual: Visual = { ...defaults().pets[0]!, group: { mode, copies }, packId, modelSettings }
  let changed!: () => void
  const host = {
    ...extra,
    list: async () => [], show: vi.fn(async () => {}), watch: async () => () => {},
    drag: vi.fn(async () => {}), resize: vi.fn(async () => {}), openChat: vi.fn(async () => {}),
    profiles: {
      list: vi.fn(async () => defaults()), visual: async () => visual,
      update: vi.fn(async () => defaults()), recover: async () => defaults(),
      watch: async (callback: () => void) => { changed = callback; return () => {} },
    },
  }
  const bus = {onmessage: (_: {data:object})=>{},postMessage:vi.fn(),close:vi.fn()}
  const env={...pageEnvironment,channel:()=>bus as unknown as BroadcastChannel}
  const ui = render(<RuntimeEnvironment.Provider value={env}><FloatingPet pet={pets[0]} host={host} /></RuntimeEnvironment.Provider>)
  await act(async () => {})
  return {
    host, ui,
    // The window must wait for the native group decision, even after its
    // old local timer would have fired. The first native draw is a ball.
    showBall(member:number){
      act(()=>bus.onmessage({data:{type:'show',round:8,member,confirm:true,action:'playing',
        shortcut:'ball',message:'',expires:Date.now()+2700}}))
    },
    async change(group: Group, patch?: Partial<Visual>) {
      visual = { ...visual, ...patch, group, revision: visual.revision + 1 }
      await act(async () => changed())
    },
  }
}

it('plays a shared action on the full group and opens only one chat for the selected copy', async () => {
  const { host, ui, showBall } = await setup('sync', [1, 0.75])
  expect(screen.getAllByRole('main')).toHaveLength(1)
  expect(screen.getAllByRole('button')).toHaveLength(3)
  expect(member(2).style.width).toBe('123px')
  advance(5000)
  expect(toyCount('ball')).toBe(0)
  showBall(0)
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

it('keeps a free member asleep while another plays a native selection, and cancels only the selected action', async () => {
  const { host,showBall } = await setup('free')
  pick(0, '打个盹')
  advance(5000)
  expect(toyCount('ball')).toBe(0)
  showBall(1)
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
  expectTimers(0) // visibility never arms a local random timer
  pick(1, '打个盹')
  await change({ mode: 'sync', copies: [1] })
  expect(screen.queryByText('呼噜呼噜…')).toBeNull()
  expectTimers(0)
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
    if (name === 'read_pack_still') return testPng('synthetic')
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
    return testPng('synthetic')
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

it('never paints or publishes a built-in silhouette while the first native look is pending', async () => {
  let finish!: (value: Visual) => void
  const visual = vi.fn(() => new Promise<Visual>(resolve => { finish = resolve }))
  const setMask = vi.fn(async () => {})
  const off = vi.fn()
  const host = {
    list: async () => [], show: vi.fn(async () => {}), watch: async () => () => {},
    drag: vi.fn(async () => {}), setMask, profiles: {
      list: async () => defaults(), visual, update: async () => defaults(), recover: async () => defaults(),
      watch: async () => off,
    },
  }
  const view = render(<FloatingPet pet={pets[0]} host={host} />)
  await act(async () => {})
  advance(300)
  expect(visual).toHaveBeenCalledOnce()
  expect(view.container.querySelector('canvas')).toBeNull()
  expect(drawFairy).not.toHaveBeenCalled()
  expect(setMask).not.toHaveBeenCalled()
  view.unmount()
  await act(async () => finish({ ...defaults().pets[0]!, packId: 'custom' }))
  expect(off).toHaveBeenCalledOnce()
  expect(invoke).not.toHaveBeenCalled()
  expect(setMask).not.toHaveBeenCalled()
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
    if (name === 'read_pack_still') return testPng('image')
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
  // The next surface owns this window before its first decoded frame.
  // A zero-height layout still needs a real, entirely transparent row.
  expect(setMask).toHaveBeenLastCalledWith([[]])
  expect(setMask).not.toHaveBeenCalledWith([])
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

const settle = () => act(async () => { await vi.dynamicImportSettled() })
const unavailable = '当前环境无法创建 WebGL 2 画布。'
const retryLabel = '重试三维形象'
const settings = { packId: 'mixed', mode: '3d', lightweight: true, view: { ...autoView, yaw: 30 } } as const
function models() {
  renderer(true)
  vi.stubGlobal('createImageBitmap', async () => ({ width: 60, height: 30, close() {} }))
  invoke.mockImplementation(async (name, { packId, action }) => {
    if (name === 'resolve_pack_action') return {
      resolvedAction: action, regions: [], posterAvailable: packId === 'cover',
      model: packId === 'video' ? undefined : {
        type: 'glb', assetId: 0, view: autoView, clips: {}, expressions: [], animations: [],
      },
      candidates: packId === 'video' ? [{ kind: 'video', assetId: 1, hasPoster: true, hasAudio: true }]
        : packId === 'mixed' ? [{ kind: 'still', assetId: 1 }] : [],
    }
    if (name === 'read_pack_model') return new ArrayBuffer(16)
    if (name === 'read_pack_still') return testPng('synthetic')
    throw Error('unexpected command')
  })
}

function scene() {
  return {
    animated: false, update: vi.fn(), dispose: vi.fn(),
    draw: vi.fn(() => document.createElement('canvas')),
    stats: () => ({ scenes: 1, contexts: 1, geometries: 0, textures: 0, animations: 0 }),
  }
}

it.each(['mixed', 'cover', 'model'])('retries one shared model after fallback for %s without changing preferences', async packId => {
  models()
  const recovered = scene()
  openScene.mockRejectedValueOnce(Error(unavailable)).mockResolvedValueOnce(recovered)
  const preference = { ...settings, packId }
  const { host, change } = await setup('sync', [0.75, 0.5], packId, preference)
  await settle()
  expect(screen.getByRole('status').textContent).toContain('右键重试')
  expect(getFrame(member(2).querySelector('canvas')!)?.aspect).toBe(packId === 'model' ? 1 : 2)
  pick(2, '抛球')
  await settle()
  expect(screen.getByRole('status').textContent).toBe('看我接球！')
  await change({ mode: 'sync', copies: [0.75, 1.5] })
  await settle()
  expect(openScene).toHaveBeenCalledOnce()
  fireEvent.keyDown(member(1), { key: 'F10', shiftKey: true })
  expect(screen.getByText(unavailable)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: retryLabel }))
  await settle()
  expect(openScene).toHaveBeenCalledTimes(2)
  expect(recovered.update).toHaveBeenCalledWith('idle', preference, true)
  expect(screen.getByRole('status').textContent).toBe('')
  expect(document.activeElement).toBe(member(1))
  const frame = getFrame(member(2).querySelector('canvas')!)
  expect(frame?.aspect).toBe(1)
  expect(getFrame(member(0).querySelector('canvas')!)).toBe(frame)
  fireEvent.contextMenu(member(0))
  expect(screen.queryByText(retryLabel)).toBeNull()
  expect(host.profiles.update).not.toHaveBeenCalled()
  expect(host.openChat).not.toHaveBeenCalled()
  expect(fetch).not.toHaveBeenCalled()
  expect(invoke.mock.calls.every(([name]) =>
    ['resolve_pack_action', 'read_pack_model', 'read_pack_still'].includes(name))).toBe(true)
})

it('keeps healthy scenes when a third timeline hits the pool limit and retires its retry when it rejoins', async () => {
  models()
  const idle = scene(), asleep = scene()
  openScene.mockResolvedValueOnce(idle).mockResolvedValueOnce(asleep)
  await setup('free', [0.75, 0.5], 'mixed', settings)
  await settle()
  pick(1, '打个盹')
  await settle()
  pick(2, '抛球')
  await settle()
  fireEvent.contextMenu(member(2))
  expect(screen.getByText(/三维画布已满/)).toBeTruthy()
  fireEvent.click(screen.getByText(retryLabel))
  await settle()
  fireEvent.contextMenu(member(1))
  expect(screen.getByText(/三维画布已满/)).toBeTruthy()
  expect(openScene).toHaveBeenCalledTimes(2)
  expect(idle.dispose).not.toHaveBeenCalled()
  expect(asleep.dispose).not.toHaveBeenCalled()
  fireEvent.keyDown(window, { key: 'Escape' })
  pick(2, '取消动作')
  await settle()
  fireEvent.contextMenu(member(2))
  expect(screen.queryByText(retryLabel)).toBeNull()
  expect(screen.queryByText(/三维画布已满/)).toBeNull()
})

it('clears failure on a 2D preference or pack change and never interprets a video notice as a model failure', async () => {
  models()
  openScene.mockRejectedValueOnce(Error(unavailable)).mockResolvedValueOnce(scene())
  const group: Group = { mode: 'sync', copies: [0.75] }
  const { change } = await setup('sync', [0.75], 'mixed', settings)
  await settle()
  expect(screen.getByRole('status').textContent).toContain('右键重试')
  await change(group, { modelSettings: { ...settings, mode: '2d' } })
  await settle()
  expect(screen.getByRole('status').textContent).toBe('')
  expect(openScene).toHaveBeenCalledOnce()
  await change(group, { modelSettings: settings })
  await settle()
  const lost = openScene.mock.calls[1]![2]
  await act(async () => lost('上下文已丢失。'))
  expect(screen.getByRole('status').textContent).toContain('右键重试')
  await change(group, { packId: 'video', modelSettings: null })
  await settle()
  await act(async () => lost('迟到的错误'))
  expect(member(0).querySelector('canvas')!.title).toContain('减少动态效果')
  expect(screen.getByRole('status').textContent).toBe('')
  fireEvent.contextMenu(member(1))
  expect(screen.queryByText(retryLabel)).toBeNull()
  expect(openScene).toHaveBeenCalledTimes(2)
})

it('retries a failed source once when effective lightweight mode changes and updates a healthy scene in place', async () => {
  models()
  const recovered = scene()
  openScene.mockRejectedValueOnce(Error(unavailable)).mockResolvedValueOnce(recovered)
  const group: Group = { mode: 'sync', copies: [0.75] }
  const normal = { ...settings, lightweight: false }
  const { change } = await setup('sync', group.copies, 'mixed', { ...settings, lightweight: undefined })
  await settle()
  await change(group, { modelSettings: normal })
  await settle()
  expect(openScene).toHaveBeenCalledOnce()
  expect(screen.getByRole('status').textContent).toContain('右键重试')
  await change(group, { modelSettings: settings })
  await settle()
  expect(openScene).toHaveBeenCalledTimes(2)
  expect(recovered.update).toHaveBeenCalledWith('idle', settings, true)
  expect(screen.getByRole('status').textContent).toBe('')
  await change(group, { modelSettings: normal })
  await settle()
  expect(recovered.update).toHaveBeenLastCalledWith('idle', normal, true)
  expect(recovered.dispose).not.toHaveBeenCalled()
  expect(openScene).toHaveBeenCalledTimes(2)
})

async function spread(mode: Group['mode'], trackDrag = false) {
  const members = [
    { left: 6, top: 0, size: 164 },
    { left: 240, top: 0, size: 120 },
    { left: 240, top: 0, size: 200 },
  ]
  const interaction = vi.fn(async (_active: boolean) => {})
  const placeMembers = vi.fn(async (drag?: MemberDrag) => {
    if (drag?.member !== undefined) members[drag.member]!.top = 220
    return { width: 500, height: 460, members: members.map(item => ({ ...item })) }
  })
  const group = await setup(mode, [0.75, 1.25], null, undefined, {
    status: async () => ({ mode: 'desktop', tray: true, canPosition: true, trackDrag }),
    placeMembers, interaction,
  })
  const paint = (index: number, alpha = 255, placeholder = false) => {
    const canvas = member(index).querySelector('canvas')!
    const { left, top, size } = members[index]!
    vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue(new DOMRect(left, top, size, size))
    setFrame(canvas, { aspect: 1, regions: [], rect: { x: 0, y: 0, width: 1, height: 1 },
      placeholder, alphaAt: () => alpha, copyTo: () => {} }, false)
  }
  return { ...group, interaction, placeMembers, paint }
}

const press = { pointerId: 3, button: 0, buttons: 1, isPrimary: true, clientX: 300, clientY: 60 }

it.each(['mouse', 'touch', 'pen'])('checks the native mouse button only for X11 mouse input (%s)', async pointerType => {
  const { paint, placeMembers } = await spread('sync', true)
  paint(1)
  paint(2, 0)
  const down = { ...press, pointerType }
  fireEvent.pointerDown(member(2), down)
  await act(async () => { fireEvent.pointerMove(member(2), { ...down, clientX: 315 }) })
  expect(placeMembers.mock.calls.at(-1)![0]?.mouse).toBe(pointerType === 'mouse' ? true : undefined)
  const count = placeMembers.mock.calls.length
  await act(async () => { fireEvent.pointerUp(window, { ...down, buttons: 0 }) })
  expect(placeMembers).toHaveBeenCalledTimes(count + (pointerType === 'mouse' ? 0 : 1))
  fireEvent.contextMenu(member(1))
  fireEvent.pointerDown(screen.getByTitle('按住名牌拖动整组'), { ...down, clientX: 250, clientY: 230 })
  expect(placeMembers.mock.calls.at(-1)![0]?.mouse).toBe(pointerType === 'mouse' ? true : undefined)
  await act(async () => { fireEvent.pointerCancel(window, down) })
})

it.each(['sync', 'free'] as const)('ignores the front copy’s poster only while loading in %s mode', async mode => {
  const { paint, placeMembers } = await spread(mode)
  paint(1)
  paint(2, 255, true)
  fireEvent.contextMenu(member(2), { ...press, button: 2 })
  expect(member(1).getAttribute('aria-expanded')).toBe('true')
  fireEvent.keyDown(window, { key: 'Escape' })
  fireEvent.pointerDown(member(2), press)
  fireEvent.pointerMove(member(2), { ...press, clientX: 315 })
  expect(placeMembers).toHaveBeenLastCalledWith({ member: 1, anchor: [.5, .5] })
  await act(async () => { fireEvent.pointerUp(window, press) })
  paint(2)
  fireEvent.contextMenu(member(2), { ...press, button: 2 })
  expect(member(2).getAttribute('aria-expanded')).toBe('true')
})

it.each(['sync', 'free'] as const)('moves the painted member under transparent overlap in %s mode', async mode => {
  const { placeMembers, paint, host, ui, interaction, change } = await spread(mode)
  paint(1)
  paint(2, 0)
  fireEvent.contextMenu(member(2), { ...press, button: 2 })
  expect(member(1).getAttribute('aria-expanded')).toBe('true')
  fireEvent.keyDown(window, { key: 'Escape' })
  fireEvent.pointerDown(member(2), press)
  fireEvent.pointerMove(member(2), { ...press, clientX: 315 })
  expect(placeMembers).toHaveBeenLastCalledWith({ member: 1, anchor: [0.5, 0.5] })
  expect(host.drag).not.toHaveBeenCalled()
  await act(async () => { fireEvent.pointerUp(window, press) })
  expect(interaction).toHaveBeenLastCalledWith(false)
  expect([0, 1, 2].map(i => member(i).style.top)).toEqual(['0px', '220px', '0px'])
  await change({ copies: [0.75, 1.25], mode: mode === 'sync' ? 'free' : 'sync' })
  expect(member(1).style.top).toBe('220px')
  paint(0)
  fireEvent.pointerDown(member(0), { ...press, clientX: 88, clientY: 82 })
  fireEvent.pointerMove(member(0), { ...press, shiftKey: true })
  expect(placeMembers).toHaveBeenLastCalledWith({ member: 0, anchor: [0.5, 0.5] })
  expect(host.openChat).not.toHaveBeenCalled()
  ui.unmount()
  expect(interaction).toHaveBeenLastCalledWith(false)
  const count = placeMembers.mock.calls.length
  fireEvent.pointerMove(window, press)
  advance(31_000)
  expect(placeMembers.mock.calls.length).toBe(count)
  expectTimers(0)
})

it('uses the nameplate to move the entire group and cancels the capture on hide', async () => {
  const { placeMembers, host, interaction } = await spread('free')
  fireEvent.contextMenu(member(1))
  fireEvent.pointerDown(screen.getByTitle('按住名牌拖动整组'), { ...press, clientX: 250, clientY: 230 })
  expect(placeMembers).toHaveBeenLastCalledWith({ member: undefined, anchor: [0.5, 0.5] })
  expect(host.drag).not.toHaveBeenCalled()
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
  fireEvent(document, new Event('visibilitychange'))
  expect(interaction).toHaveBeenLastCalledWith(false)
  const count = placeMembers.mock.calls.length
  fireEvent.pointerMove(window, press)
  fireEvent.pointerUp(window, press)
  expect(placeMembers.mock.calls.length).toBe(count)
})

it('wakes the chosen static member once without touching or chatting and retires all three final poses', async () => {
  renderer(true)
  const { host, ui } = await setup('free', [1, 1])
  const stages = () => [0, 1, 2].map(i => member(i).dataset.sleepStage)
  for (const i of [0, 1, 2]) pick(i, '打个盹')
  fireEvent.click(member(0))
  advance(400)
  fireEvent.click(member(0))
  fireEvent.doubleClick(member(0))
  advance(100)
  expect(stages()).toEqual(['sleep-rise', 'sleep-deep', 'sleep-deep'])
  pick(1, '叫醒')
  advance(400)
  fireEvent.click(member(2))
  expect(stages()).toEqual(['sleep-rise', 'sleep-rise', 'sleep-call'])
  advance(100)
  advance(300)
  advance(200)
  advance(400)
  expect(stages()).toEqual([undefined, undefined, undefined])
  expect(host.openChat).not.toHaveBeenCalled()
  expect(document.querySelector('.fairy-nest')).toBeNull()
  ui.unmount()
  expectTimers(0)
})
