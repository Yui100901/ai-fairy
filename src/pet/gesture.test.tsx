// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { canvasFrame, setFrame } from '../appearance/frame'
import type { Desktop } from '../desktop'
import { pets } from '../preview/model'
import { defaults } from '../profiles/model'
import { FloatingPet } from './FloatingPet'
import { zoneAt } from './gesture'

const grant = vi.hoisted(()=>vi.fn(async()=>({revision:1,single:{avoid:true}})))
vi.mock('../psychology/bridge',()=>({stimulate:grant}))
vi.mock('../psychology/useMind',()=>({useWindowMind:()=>({status:'ready',mind:{revision:1}}),useActivity:vi.fn()}))
vi.mock('../appearance/drawFairy', () => ({ drawFairy: vi.fn() }))

afterEach(() => {
  cleanup()
  grant.mockReset()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

function bridge() {
  return {
    list: vi.fn(async () => []),
    watch: vi.fn(async () => vi.fn()),
    show: vi.fn(async () => {}),
    drag: vi.fn(async () => {}),
    interaction: vi.fn(async (_active: boolean) => {}),
  } satisfies Desktop
}

function pixels(canvas: HTMLCanvasElement) {
  canvas.width = canvas.height = 328
  const getImageData = vi.fn(() => ({ data: Uint8ClampedArray.of(0, 0, 0, 255) }))
  const context = { getImageData } as unknown as CanvasRenderingContext2D
  vi.spyOn(canvas, 'getContext').mockReturnValue(context)
  setFrame(canvas, canvasFrame(canvas, context))
  vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 20, 164, 164))
  return getImageData
}

const head = { clientX: 92, clientY: 61 }
const body = { clientX: 92, clientY: 150 }

it('checks a single backing pixel and normalizes custom regions inside letterboxed frames', () => {
  const canvas = document.createElement('canvas')
  const read = pixels(canvas)
  expect(zoneAt(canvas, 92, 61)).toBe('head')
  expect(read).toHaveBeenCalledWith(164, 82, 1, 1)
  read.mockReturnValueOnce({ data: Uint8ClampedArray.of(0, 0, 0, 23) })
  expect(zoneAt(canvas, 92, 61)).toBeNull()
  setFrame(canvas, canvasFrame(canvas, canvas.getContext('2d')!, 2, [
    { id: 'body', x: 0, y: 0, width: 0.8, height: 1 },
    { id: 'head', x: 0.4, y: 0, width: 0.2, height: 0.2 },
  ]))
  expect(zoneAt(canvas, 92, 60)).toBeNull()
  expect(zoneAt(canvas, 92, 70)).toBe('head')
  expect(zoneAt(canvas, 92, 90)).toBe('body')
  expect(zoneAt(canvas, 160, 90)).toBeNull()
  setFrame(canvas, canvasFrame(canvas, canvas.getContext('2d')!, .5, [
    { id: 'head', x: 0, y: 0, width: 2, height: 1 },
  ]))
  expect(zoneAt(canvas, 44, 125)).toBeNull()
  expect(zoneAt(canvas, 92, 150)).toBe('body')
})

it('opens chat once for two body clicks without passing a destination or a message', () => {
  const host = { ...bridge(), openChat: vi.fn(async () => {}) }
  render(<FloatingPet pet={pets[0]} host={host} />)
  const touch = screen.getByLabelText('摸摸小白的头')
  pixels(touch.querySelector('canvas')!)
  vi.stubGlobal('CanvasRenderingContext2D', class {})
  vi.stubGlobal('matchMedia', () => Object.assign(new EventTarget(), { matches: true }))
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} takeRecords() {} })
  fireEvent.click(touch, { ...head, detail: 1 })
  expect(screen.getByText('再摸一下！')).toBeTruthy()
  fireEvent.click(touch, { ...body, detail: 2 })
  fireEvent.doubleClick(touch, body)
  expect(host.openChat).not.toHaveBeenCalled()
  fireEvent.click(touch, { ...body, detail: 1 })
  expect(screen.getByText('双击身体可聊天')).toBeTruthy()
  fireEvent.click(touch, { ...body, detail: 2 })
  fireEvent.doubleClick(touch, body)
  expect(host.openChat.mock.calls).toEqual([[]])
  expect(screen.getByText('已在小屋打开对话')).toBeTruthy()
  expect(host.show).not.toHaveBeenCalled()
  expect(host.drag).not.toHaveBeenCalled()
})

it('releases the native mask, cancels on demand, and ignores stale play timers', () => {
  vi.useFakeTimers()
  const host = bridge()
  const view = render(<FloatingPet pet={pets[1]} host={host} />)
  const touch = screen.getByLabelText('摸摸星星的头')
  fireEvent.contextMenu(touch)
  expect(host.interaction).toHaveBeenLastCalledWith(true)
  fireEvent.click(screen.getByText('抛球'))
  expect(host.interaction).toHaveBeenLastCalledWith(false)
  expect(screen.getByText('看我接球！')).toBeTruthy()
  act(() => vi.advanceTimersByTime(1800))
  fireEvent.contextMenu(screen.getByRole('main'))
  fireEvent.click(screen.getByText('吃零食'))
  act(() => vi.advanceTimersByTime(1000))
  expect(screen.getByText('真好吃！')).toBeTruthy()
  act(() => vi.advanceTimersByTime(1200))
  expect(screen.getByRole('status').textContent).toBe('')
  fireEvent.contextMenu(touch)
  fireEvent.click(screen.getByText('打个盹'))
  act(() => vi.advanceTimersByTime(5000))
  expect(screen.getByText('呼噜呼噜…')).toBeTruthy()
  fireEvent.contextMenu(touch)
  fireEvent.click(screen.getByText('取消动作'))
  expect(screen.getByRole('status').textContent).toBe('')
  fireEvent.contextMenu(touch)
  fireEvent.keyDown(window, { key: 'Escape' })
  expect(screen.queryByText('抛球')).toBeNull()
  fireEvent.contextMenu(touch)
  view.unmount()
  expect(host.interaction).toHaveBeenLastCalledWith(false)
})

it('suppresses a click after dragging and ignores its completion after hide', async () => {
  const host = bridge()
  let finish!: () => void
  host.drag.mockReturnValueOnce(new Promise<void>(done => { finish = done }))
  render(<FloatingPet pet={pets[0]} host={host} />)
  const touch = screen.getByLabelText('摸摸小白的头')
  pixels(touch.querySelector('canvas')!)
  const pointer = { ...head, pointerId: 1, button: 0, buttons: 1, isPrimary: true }
  fireEvent.pointerDown(touch, pointer)
  fireEvent.pointerMove(touch, { ...pointer, clientX: 97 })
  expect(host.drag).not.toHaveBeenCalled()
  fireEvent.pointerMove(touch, { ...pointer, clientX: 99 })
  expect(host.drag).toHaveBeenCalledOnce()
  expect(screen.getByText('飞起来啦！')).toBeTruthy()
  fireEvent.contextMenu(touch)
  expect(screen.queryByText('抛球')).toBeNull()
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
  fireEvent(document, new Event('visibilitychange'))
  expect(host.interaction).toHaveBeenLastCalledWith(false)
  hidden.mockReturnValue(false)
  fireEvent(document, new Event('visibilitychange'))
  await act(async () => finish())
  fireEvent.click(touch, { ...head, detail: 1 })
  expect(screen.getByRole('status').textContent).toBe('')
})

it.each([
  { x: 16, y: 188, moved: true, shift: false },
  { x: 28, y: 38.666687, moved: true, shift: true },
  { x: 90, y: 90, moved: false, shift: false },
])('checks a compressed Windows release ($x, $y) before landing', async ({ x, y, moved, shift }) => {
  vi.stubGlobal('devicePixelRatio', 1.5)
  const host = { ...bridge(), confirmDrag: vi.fn(async () => moved), toss: vi.fn() }
  let ready!: () => void
  host.interaction.mockImplementationOnce(() => new Promise(resolve => { ready = resolve }))
  render(<FloatingPet pet={pets[0]} host={host} />)
  const touch = screen.getByLabelText('摸摸小白的头')
  Object.assign(touch, { hasPointerCapture: () => true })
  pixels(touch.querySelector('canvas')!)
  const down = { pointerId: 1, button: 0, buttons: 1, isPrimary: true, clientX: 90, clientY: 90, shiftKey: shift }
  const end = { ...down, clientX: x, clientY: y }
  fireEvent.pointerDown(touch, down)
  fireEvent.pointerMove(touch, { ...down, clientX: 94 })
  expect(host.drag).not.toHaveBeenCalled()
  fireEvent.pointerMove(touch, moved ? end : { ...down, clientX: 28 })
  fireEvent.pointerMove(touch, end)
  fireEvent.pointerUp(touch, { ...end, buttons: 0 })
  fireEvent.lostPointerCapture(touch, end)
  await act(async () => {})
  expect(host.drag).toHaveBeenCalledOnce()
  expect(host.confirmDrag).not.toHaveBeenCalled()
  expect(screen.queryByText('安全着陆！')).toBeNull()
  await act(async () => ready())
  expect(host.confirmDrag).toHaveBeenCalledOnce()
  expect(host.confirmDrag).toHaveBeenCalledWith({ schema: 1, revision: expect.any(Number), grip: false,
    sample: { anchor: [90, 90], local: [x, y], scale: 1.5, at: expect.any(Number) } })
  expect(!!screen.queryByText('安全着陆！')).toBe(moved)
  expect(host.interaction).toHaveBeenLastCalledWith(false)
  expect(host.toss).not.toHaveBeenCalled()
})

it.each(['absent', 'late'])('recovers a stationary house drag after capture loss (release %s)', async release => {
  vi.useFakeTimers()
  vi.stubGlobal('devicePixelRatio', 1.5)
  const host = { ...bridge(), confirmDrag: vi.fn(async () => false), watchMove: vi.fn(async (_move: () => void) => vi.fn()) }
  render(<FloatingPet pet={pets[0]} host={host} />)
  const touch = screen.getByLabelText('摸摸小白的头')
  Object.assign(touch, { hasPointerCapture: () => true })
  pixels(touch.querySelector('canvas')!)
  const down = { pointerId: 7, button: 0, buttons: 1, isPrimary: true, clientX: 96, clientY: 92 }
  const end = { ...down, clientX: 159, clientY: 101 }
  fireEvent.pointerDown(touch, down)
  fireEvent.pointerMove(touch, end)
  await act(async () => { await vi.advanceTimersByTimeAsync(40) })
  expect(host.drag).toHaveBeenCalledOnce()
  fireEvent.lostPointerCapture(touch, end)
  await act(async () => { await vi.advanceTimersByTimeAsync(310) })
  expect(host.confirmDrag).toHaveBeenCalledWith({ schema: 1, revision: expect.any(Number), grip: false, sample: undefined })
  expect(screen.getByRole('status').textContent).toBe('')
  if (release === 'late') fireEvent.pointerUp(touch, { ...end, buttons: 0 })
  await act(async () => { await vi.advanceTimersByTimeAsync(350) })
  expect(host.confirmDrag).toHaveBeenCalledOnce()
  expect(host.interaction.mock.calls).toEqual([[true], [false]])
  expect(screen.getByRole('status').textContent).toBe('')

  // The same pet must accept a new drag and land on a confirmed move.
  pixels(touch.querySelector('canvas')!)
  host.confirmDrag.mockResolvedValueOnce(true)
  fireEvent.pointerDown(touch, down)
  fireEvent.pointerMove(touch, end)
  act(() => host.watchMove.mock.calls.at(-1)![0]())
  fireEvent.pointerUp(touch, { ...end, buttons: 0 })
  await act(async () => { await vi.advanceTimersByTimeAsync(0) })
  expect(host.drag).toHaveBeenCalledTimes(2)
  expect(host.interaction.mock.calls).toEqual([[true], [false], [true], [false]])
  expect(screen.getByText('安全着陆！')).toBeTruthy()
})

it.each(['corrected', 'stationary', 'native', 'blur', 'cancel', 'hidden'] as const)(
  'checks the standalone Windows drag before reporting a landing (%s)', async mode => {
    vi.stubGlobal('devicePixelRatio', 1.5)
    const current = defaults().pets[0]!
    let ready!: () => void
    const host = { ...bridge(), solo: { visual: current, exit: vi.fn() },
      drag: vi.fn(async () => 17), watchMove: vi.fn(async (_moved: () => void) => vi.fn()),
      confirmDrag: vi.fn(async () => mode !== 'stationary') }
    host.interaction.mockImplementationOnce(() => new Promise(resolve => { ready = resolve }))
    render(<FloatingPet pet={pets[0]} host={host} />)
    const touch = screen.getByLabelText('摸摸小白的头')
    Object.assign(touch, { hasPointerCapture: () => true })
    pixels(touch.querySelector('canvas')!)
    const down = { pointerId: 7, button: 0, buttons: 1, isPrimary: true, clientX: 96, clientY: 92 }
    const end = { ...down, clientX: 171, clientY: 167 }
    fireEvent.pointerDown(touch, down)
    fireEvent.pointerMove(touch, end)
    if (mode === 'native') host.watchMove.mock.calls.at(-1)![0]()
    if (mode === 'blur') fireEvent(window, new Event('blur'))
    if (mode === 'cancel') fireEvent.pointerCancel(touch, end)
    if (mode === 'hidden') {
      vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
      fireEvent(document, new Event('visibilitychange'))
    }
    fireEvent.pointerUp(touch, { ...end, buttons: 0 })
    fireEvent.lostPointerCapture(touch, end)
    await act(async () => {})
    expect(host.drag).toHaveBeenCalledOnce()
    expect(screen.queryByText('安全着陆！')).toBeNull()
    await act(async () => ready())
    if (['blur', 'cancel', 'hidden'].includes(mode)) expect(host.confirmDrag).not.toHaveBeenCalled()
    else expect(host.confirmDrag).toHaveBeenCalledWith({
      schema: 1, revision: current.revision, grip: false, ticket: 17,
      sample: mode === 'native' ? undefined : {
        anchor: [96, 92], local: [171, 167], scale: 1.5, at: expect.any(Number),
      },
    })
    expect(!!screen.queryByText('安全着陆！')).toBe(mode === 'corrected' || mode === 'native')
    expect(host.interaction).toHaveBeenLastCalledWith(false)
  },
)

it('interrupts play on a visual change and gives a recording priority over play and drag', async () => {
  const host = bridge()
  const current = defaults().pets[0]!
  const changed = { ...current, name: '小龙', packId: 'local', revision: 1 }
  const profiles = {
    watch: vi.fn(async (_callback: () => void) => vi.fn()),
    visual: vi.fn(async () => current),
    list: vi.fn(async () => defaults()),
    recover: vi.fn(async () => defaults()),
    update: vi.fn(async () => defaults()),
  }
  const props = { pet: pets[0], host: { ...host, profiles } }
  const view = render(<FloatingPet {...props} />)
  await act(async () => {})
  fireEvent.contextMenu(screen.getByRole('main'))
  fireEvent.click(screen.getByText('打个盹'))
  profiles.visual.mockResolvedValueOnce(changed)
  await act(async () => profiles.watch.mock.calls[0]![0]())
  expect(screen.getByLabelText('摸摸小龙的头')).toBeTruthy()
  expect(screen.getByRole('status').textContent).toBe('')
  view.rerender(<FloatingPet {...props} recording />)
  fireEvent.contextMenu(screen.getByLabelText('摸摸小龙的头'))
  expect(screen.queryByTitle('按住名牌拖动')).toBeNull()
  expect(host.drag).not.toHaveBeenCalled()
  expect(screen.queryByText('抛球')).toBeNull()
  expect(screen.getByText('聆听中…')).toBeTruthy()
})

it('accepts local paper cues only for this idle pet, yielding to a menu or a nap', () => {
  const send = vi.fn()
  const close = vi.fn()
  let signal!: (pet: string, cue?: string, round?: string) => void
  vi.stubGlobal('BroadcastChannel', class {
    onmessage?: (event: MessageEvent) => void
    constructor(readonly name: string) {
      if (name !== 'ai-fairy:demo:v1') return
      signal = (pet, cue = 'show', round = 'test') => this.onmessage?.(new MessageEvent('message', {
        data: { cue, pet, round, revision: 0, seq: 1, frame: { action: 'playing', message: '接到啦！' } },
      }))
    }
    postMessage(data: unknown) { if (this.name === 'ai-fairy:demo:v1') send(data) }
    close() { if (this.name === 'ai-fairy:demo:v1') close() }
  })
  const view = render(<FloatingPet pet={pets[0]} host={bridge()} />)
  act(() => signal('antigravity', 'check'))
  act(() => signal('codex'))
  expect(screen.getByRole('status').textContent).toBe('')
  act(() => signal('codex', 'check'))
  expect(send).toHaveBeenCalledWith(expect.objectContaining({ cue: 'ready', pet: 'codex', round: 'test', revision: 0 }))
  act(() => signal('codex', 'show', 'old'))
  expect(screen.getByRole('status').textContent).toBe('')
  act(() => signal('codex'))
  expect(screen.getByText('接到啦！')).toBeTruthy()
  fireEvent.contextMenu(screen.getByRole('main'))
  expect(send).toHaveBeenCalledWith(expect.objectContaining({ cue: 'busy', pet: 'codex', round: 'test', revision: 0 }))
  fireEvent.click(screen.getByText('打个盹'))
  act(() => signal('codex', 'check', 'next'))
  expect(send).toHaveBeenCalledWith(expect.objectContaining({ cue: 'busy', pet: 'codex', round: 'next', revision: 0 }))
  act(() => signal('codex'))
  expect(screen.getByText('呼噜呼噜…')).toBeTruthy()
  view.unmount()
  expect(close).toHaveBeenCalledOnce()
})

it('waits for movement to settle even if native drag resolves immediately', async () => {
  vi.useFakeTimers()
  const stop = vi.fn()
  const watchMove = vi.fn(async (_moved: () => void) => stop)
  const host = { ...bridge(), watchMove }
  render(<FloatingPet pet={pets[0]} host={host} />)
  fireEvent.contextMenu(screen.getByRole('main'))
  await act(async () => { fireEvent.mouseDown(screen.getByTitle('按住名牌拖动'), { button: 0 }) })
  expect(screen.queryByRole('group', { name: '精灵快捷菜单' })).toBeNull()
  expect(host.interaction).toHaveBeenLastCalledWith(true)
  act(() => vi.advanceTimersByTime(300))
  watchMove.mock.calls[0]![0]()
  act(() => vi.advanceTimersByTime(300))
  expect(screen.getByText('飞起来啦！')).toBeTruthy()
  act(() => vi.advanceTimersByTime(100))
  expect(screen.getByText('安全着陆！')).toBeTruthy()
  expect(stop).toHaveBeenCalledOnce()
  expect(host.interaction).toHaveBeenLastCalledWith(false)
  host.drag.mockReturnValueOnce(new Promise<void>(() => {}))
  fireEvent.contextMenu(screen.getByRole('main'))
  fireEvent.mouseDown(screen.getByTitle('按住名牌拖动'), { button: 0 })
  act(() => vi.advanceTimersByTime(30_000))
  expect(screen.getByRole('status').textContent).toBe('请回主窗口')
  expect(screen.getByLabelText('摸摸小白的头').hasAttribute('disabled')).toBe(false)
  expect(host.interaction).toHaveBeenLastCalledWith(false)
})

it('ignores right clicks through transparent pixels but still allows the keyboard menu', () => {
  render(<FloatingPet pet={pets[0]} />)
  const touch = screen.getByLabelText('摸摸小白的头')
  const sample = pixels(touch.querySelector('canvas')!)
  sample.mockReturnValueOnce({ data: Uint8ClampedArray.of(0, 0, 0, 23) })
  fireEvent.contextMenu(touch, { ...head, button: 2 })
  expect(screen.queryByLabelText('关闭快捷菜单')).toBeNull()
  fireEvent.keyDown(touch, { key: 'F10', shiftKey: true })
  expect(screen.getByLabelText('关闭快捷菜单')).toBeTruthy()
})

function draggingHost() {
  let dropped!: () => void
  const host = {
    ...bridge(),
    attention: { gaze: false, typing: false, flee: false, escape: true },
    evade: vi.fn(async (_reason: string) => {}),
  }
  host.drag.mockImplementation(() => new Promise<void>(done => { dropped = done }))
  const view = render(<FloatingPet pet={pets[0]} host={host} />)
  const touch = screen.getByLabelText('摸摸小白的头')
  pixels(touch.querySelector('canvas')!)
  const pointer = { ...head, pointerId: 4, button: 0, buttons: 1, isPrimary: true }
  function grab(force = false) {
    // The mock player does not publish a fresh frame after landing.
    const canvas = touch.querySelector('canvas')!
    setFrame(canvas, canvasFrame(canvas, canvas.getContext('2d')!))
    fireEvent.pointerDown(touch, { ...pointer, shiftKey: force })
    fireEvent.pointerMove(touch, { ...pointer, clientX: 128 })
  }
  async function release() {
    fireEvent.pointerUp(window, { pointerId: 4, button: 0, isPrimary: true })
    await act(async () => dropped())
    fireEvent.click(touch, { ...head, detail: 1 })
  }
  return { host, view, grab, release, drop: () => dropped() }
}

it('only wiggles during a successful long drag, then waits for an actual release and cools down', async () => {
  vi.useFakeTimers()
  const { host, grab, release } = draggingHost()
  grant.mockResolvedValueOnce({revision:1,single:{avoid:true}}).mockResolvedValueOnce({revision:1,single:{avoid:false}})
  grab()
  act(() => vi.advanceTimersByTime(1199))
  expect(screen.getByText('飞起来啦！')).toBeTruthy()
  await act(async () => { await vi.advanceTimersByTimeAsync(1800) })
  expect(screen.getByText('扭一扭，想溜走…')).toBeTruthy()
  expect(host.evade).not.toHaveBeenCalled()
  await release()
  expect(host.evade).toHaveBeenCalledExactlyOnceWith('escape')
  expect(screen.getByText('溜啦！')).toBeTruthy()
  act(() => vi.advanceTimersByTime(950))
  grab()
  await act(async () => { await vi.advanceTimersByTimeAsync(2000) })
  await release()
  expect(grant).toHaveBeenCalledTimes(2)
  expect(grant).toHaveBeenCalledWith(expect.objectContaining({id:'codex'}),'attention.drag',expect.any(String))
  expect(host.evade).toHaveBeenCalledOnce()
  expect(screen.getByText('安全着陆！')).toBeTruthy()
})

it('honors short, forced, missed and canceled drags without moving the cursor or pet', async () => {
  vi.useFakeTimers()
  const { host, grab, release, view } = draggingHost()
  grant.mockResolvedValueOnce({revision:1,single:{avoid:false}})
  grab()
  await release()
  act(() => vi.advanceTimersByTime(950))
  grab(true)
  await act(async () => { await vi.advanceTimersByTimeAsync(1800) })
  await release()
  expect(grant).not.toHaveBeenCalled()
  act(() => vi.advanceTimersByTime(950))
  grab()
  await act(async () => { await vi.advanceTimersByTimeAsync(1800) })
  await release()
  expect(grant).toHaveBeenCalledOnce()
  act(() => vi.advanceTimersByTime(950))
  grab()
  await act(async () => { await vi.advanceTimersByTimeAsync(1800) })
  view.unmount()
  await release()
  expect(host.evade).not.toHaveBeenCalled()
})

it.each(['cancel', 'shift', 'other'])('drops long drag on %s even with delayed native acceptance', async kind => {
  vi.useFakeTimers()
  const { host, grab, release, drop } = draggingHost()
  grab()
  await act(async () => { await vi.advanceTimersByTimeAsync(1400) })
  if (kind === 'other') {
    fireEvent.pointerUp(window, { pointerId: 9, button: 0 })
    await act(async () => drop())
    act(() => vi.advanceTimersByTime(360))
  } else {
    if (kind === 'cancel') fireEvent.pointerCancel(window, { pointerId: 4 })
    else fireEvent.pointerUp(window, { pointerId: 4, button: 0, shiftKey: true })
    await release()
  }
  expect(host.evade).not.toHaveBeenCalled()
})

it('never treats a quiet position stream as permission to escape', async () => {
  vi.useFakeTimers()
  const { host, grab, drop } = draggingHost()
  grab()
  await act(async () => { await vi.advanceTimersByTimeAsync(1800) })
  await act(async () => drop())
  act(() => vi.advanceTimersByTime(400))
  expect(host.evade).not.toHaveBeenCalled()
  expect(screen.getByText('安全着陆！')).toBeTruthy()
})

it('cancels a pending escape on revocation and when dragging by the menu', async () => {
  vi.useFakeTimers()
  const { host, grab, release, view } = draggingHost()
  grab()
  await act(async () => { await vi.advanceTimersByTimeAsync(1800) })
  expect(screen.getByText('扭一扭，想溜走…')).toBeTruthy()
  host.attention.escape = false
  view.rerender(<FloatingPet pet={pets[0]} host={host} />)
  await release()
  expect(host.evade).not.toHaveBeenCalled()
  act(() => vi.advanceTimersByTime(31_000))
  host.attention.escape = true
  view.rerender(<FloatingPet pet={pets[0]} host={host} />)
  fireEvent.contextMenu(screen.getByRole('main'))
  fireEvent.mouseDown(screen.getByTitle('按住名牌拖动'), { button: 0 })
  await act(async () => { await vi.advanceTimersByTimeAsync(1800) })
  await release()
  expect(host.drag).toHaveBeenCalledTimes(2)
  expect(host.evade).not.toHaveBeenCalled()
})

it.each(['x11', 'wayland', 'windows'] as const)('keeps a primary drag on the selected %s host path', async platform => {
  const x11 = platform === 'x11'
  const host = {
    ...bridge(),
    status: async () => ({
      mode: platform === 'wayland' ? 'wayland' as const : 'desktop' as const,
      tray: true, canPosition: platform !== 'wayland', trackDrag: x11,
    }),
    trackDrag: vi.fn(async () => {}),
    confirmDrag: vi.fn(async () => false),
  } satisfies Desktop
  await act(async () => { render(<FloatingPet pet={pets[0]} host={host} />) })
  const touch = screen.getByLabelText('摸摸小白的头')
  Object.assign(touch, { hasPointerCapture: () => true })
  pixels(touch.querySelector('canvas')!)
  const down = { ...head, pointerId: 1, button: 0, buttons: 1, isPrimary: true }
  fireEvent.pointerDown(touch, down)
  await act(async () => { fireEvent.pointerMove(touch, { ...down, clientX: 110 }) })
  expect(host.drag).toHaveBeenCalledTimes(x11 ? 0 : 1)
  expect(host.trackDrag).toHaveBeenCalledTimes(x11 ? 1 : 0)
  await act(async () => { fireEvent.pointerUp(touch, { ...down, clientX: 110, buttons: 0 }) })
  if (x11) expect(screen.queryByText('安全着陆！')).toBeNull()
  expect(host.interaction).toHaveBeenLastCalledWith(false)
})

it('captures the X11 menu handle on the persistent surface and skips the mouse fallback', async () => {
  const host = {
    ...bridge(),
    status: async () => ({ mode: 'desktop' as const, tray: false, canPosition: true, trackDrag: true }),
    trackDrag: vi.fn(async () => {}),
    confirmDrag: vi.fn(async () => false),
  } satisfies Desktop
  await act(async () => { render(<FloatingPet pet={pets[0]} host={host} />) })
  const surface = screen.getByRole('main')
  const capture = vi.fn()
  Object.assign(surface, { setPointerCapture: capture })
  fireEvent.contextMenu(screen.getByLabelText('摸摸小白的头'))
  const tag = screen.getByTitle('按住名牌拖动')
  const down = { pointerId: 9, isPrimary: true, button: 0, buttons: 1, clientX: 85, clientY: 24 }
  fireEvent.pointerDown(tag, { ...down, isPrimary: false })
  expect(capture).not.toHaveBeenCalled()
  await act(async () => {
    fireEvent.pointerDown(tag, down)
    fireEvent.mouseDown(tag, down)
  })
  expect(capture).toHaveBeenCalledWith(9)
  expect(host.drag).not.toHaveBeenCalled()
  expect(host.trackDrag).toHaveBeenCalledOnce()
  await act(async () => { fireEvent.pointerUp(surface, { ...down, buttons: 0 }) })
  expect(host.confirmDrag).toHaveBeenCalledOnce()
  expect(host.interaction).toHaveBeenLastCalledWith(false)
})
