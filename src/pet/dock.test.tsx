// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { invoke } from '@tauri-apps/api/core'
import { afterEach, expect, it, vi } from 'vitest'
import type { Desktop } from '../desktop'
import { pets } from '../preview/model'
import { standard } from '../social/model'
import { candidate, readDock, useDock, useDockSettings, usePeek, type EdgeReply, type EdgeRequest } from './dock'
import { FloatingPet } from './FloatingPet'
import { maskRows } from './hitMap'

vi.mock('@tauri-apps/api/core', { spy: true })
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {} }))

const desktop = { mode: 'desktop' as const, canPosition: true, tray: false }
const before = { monitor: 'left', x: .3, y: .45 }
const position = { monitor: 'left', x: 0, y: .45 }
const reply = { before, point: position, right: false, gap: 8 }
const makeHost = () => ({
  edge: vi.fn(async (request: EdgeRequest) => request.op === 'read' ? { ...reply, point: before } : reply),
  status: async () => desktop,
  list: async () => [],
  watch: async () => () => {},
  drag: vi.fn(async () => {}),
  show: vi.fn(async () => {}),
} satisfies Desktop)
afterEach(() => {
  cleanup()
  localStorage.clear()
  vi.useRealTimers()
  vi.mocked(invoke).mockReset()
  vi.unstubAllGlobals()
})

it('leaves old and corrupt profiles free and round-trips local positions without touching the profile', () => {
  for (const raw of [null, '{', '{}', 'null', '{"mode":"drift"}']) expect(readDock(raw).mode).toBe('free')
  const { result } = renderHook(() => useDockSettings('codex'))
  expect(localStorage.length).toBe(0)
  const settings = { mode: 'peek' as const, side: 'left' as const, snap: 'edge' as const,
    free: before, position: { right: false, point: position } }
  act(() => result.current.update(settings))
  expect(result.current.value).toEqual(settings)
  expect(readDock(JSON.stringify({ ...settings, free: { ...before, x: 2 } })).free).toBeUndefined()
  expect(readDock(JSON.stringify({ ...settings, position: { right: 'no', point: position } })).position).toBeUndefined()
  expect(renderHook(() => useDockSettings('other')).result.current.value.mode).toBe('free')
})

it('uses hysteresis and the locked side for the candidate, including left (false)', () => {
  expect(candidate(reply, 'auto')).toBe(false)
  expect(candidate(reply, 'right')).toBeUndefined()
  expect(candidate({ ...reply, gap: 22 }, 'auto')).toBeUndefined()
  expect(candidate({ ...reply, gap: 22 }, 'auto', false)).toBe(false)
  expect(candidate({ ...reply, gap: 33 }, 'auto', false)).toBeUndefined()
  expect(candidate({ ...reply, right: true, gap: 22 }, 'auto', false)).toBeUndefined()
})

it('restores the pre-drag location after a confirmed snap, including after a restart and resize', async () => {
  const host = makeHost()
  const settings = renderHook(() => useDockSettings('codex'))
  act(() => settings.result.current.update({ snap: 'peek' }))
  const hook = (drag: boolean) => useDock('codex', host, desktop, false, drag, 'original')
  const view = renderHook(hook, { initialProps: false })
  expect(host.edge).not.toHaveBeenCalled()
  act(() => view.result.current.detach())
  view.rerender(true)
  await act(async () => {})
  expect(view.result.current.armed).toBe(false)
  await act(async () => { expect(await view.result.current.tryDock()).toBe(true) })
  view.rerender(false)
  await act(async () => {})
  expect(host.edge).toHaveBeenCalledWith({ op: 'dock', right: null, preferred: null, snap: true })
  expect(view.result.current.peek).toBe('left')
  view.unmount()
  host.edge.mockClear()
  const second = renderHook((layout: string) => useDock('codex', host, desktop, false, false, layout),
    { initialProps: 'original' })
  expect(host.edge).toHaveBeenCalledWith({ op: 'dock', right: false, preferred: position, snap: false })
  second.rerender('original + two copies')
  expect(host.edge.mock.calls).toHaveLength(2)
  await act(async () => second.result.current.select('free'))
  expect(host.edge).toHaveBeenLastCalledWith({ op: 'restore', point: before })
  expect(settings.result.current.value.position).toBeUndefined()
  expect(settings.result.current.value.snap).toBe('peek')
})

it('suspends in fullscreen, retries after wake, then a no-tray recall cancels late placement and timers', async () => {
  vi.useFakeTimers()
  let reset = () => {}
  let finish!: (reply: EdgeReply) => void
  const host = { ...makeHost(), watchRecall: async (clear: () => void) => { reset = clear; return () => {} } }
  host.edge.mockRejectedValueOnce('edge-busy').mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  const { result } = renderHook(() => useDock('one', host, desktop, false, false, '100%'))
  await act(async () => result.current.select('peek'))
  expect(result.current.active).toBe(true)
  expect(result.current.peek).toBeUndefined()
  await act(async () => vi.advanceTimersByTime(3000))
  act(reset)
  await act(async () => finish(reply))
  expect(result.current.active).toBe(false)
  await act(async () => vi.advanceTimersByTime(9000))
  expect(host.edge).toHaveBeenCalledTimes(2)
})

it('aborts on a drag and keeps the free mode on unavailable displays or a failed reservation', async () => {
  const host = makeHost()
  const settings = renderHook(() => useDockSettings('x'))
  act(() => settings.result.current.update({ mode: 'peek' }))
  const hook = renderHook((eligible: boolean) =>
    useDock('x', host, eligible ? desktop : { ...desktop, mode: 'wayland', canPosition: false }, false, false, '100%'),
  { initialProps: false })
  expect(host.edge).not.toHaveBeenCalled()
  expect(hook.result.current.active).toBe(false)
  let finish!: (reply: EdgeReply) => void
  host.edge.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  hook.rerender(true)
  act(() => hook.result.current.detach())
  await act(async () => finish(reply))
  expect(hook.result.current.active).toBe(false)
  host.edge.mockRejectedValueOnce('此侧没有空位')
  await act(async () => hook.result.current.select('edge'))
  expect(hook.result.current.reason).toContain('没有空位')
  expect(settings.result.current.value.mode).toBe('free')
})

it('ignores a strong throw even on the OS drag path', async () => {
  vi.useFakeTimers()
  vi.stubGlobal('screenX', 0)
  let move = () => {}
  const host = { ...makeHost(), watchMove: async (changed: () => void) => { move = changed; return () => {} } }
  const settings = renderHook(() => useDockSettings('solo'))
  act(() => settings.result.current.update({ snap: 'edge' }))
  const hook = renderHook((drag: boolean) => useDock('solo', host, desktop, false, drag, '100%'), { initialProps: false })
  act(() => hook.result.current.detach())
  hook.rerender(true)
  await act(async () => vi.advanceTimersByTime(50))
  vi.stubGlobal('screenX', 110)
  act(move)
  expect(hook.result.current.armed).toBe(false)
  expect(await hook.result.current.tryDock()).toBe(false)
})

it('debounces approaching and leaving, pausing during user interactions and suppressing reminders in quiet mode', () => {
  vi.useFakeTimers()
  const idle = { hover: false, held: false, quiet: false, work: '' }
  const hook = renderHook(({ hover, held, quiet, work }) => usePeek(undefined, 'right', hover, held, quiet, work),
    { initialProps: idle })
  const wait = (ms: number) => act(() => vi.advanceTimersByTime(ms))
  hook.rerender({ ...idle, hover: true })
  wait(110)
  hook.rerender(idle)
  wait(30)
  expect(hook.result.current).toBe('right')
  hook.rerender({ ...idle, hover: true })
  wait(120)
  expect(hook.result.current).toBeUndefined()
  hook.rerender(idle)
  wait(620)
  hook.rerender({ ...idle, held: true })
  wait(1500)
  expect(hook.result.current).toBeUndefined()
  hook.rerender(idle)
  wait(650)
  expect(hook.result.current).toBe('right')
  for (const work of ['work-waiting', 'work-done']) {
    hook.rerender({ ...idle, quiet: true, work })
    wait(200)
    expect(hook.result.current).toBe('right')
    hook.rerender({ ...idle, work })
    wait(120)
    expect(hook.result.current).toBeUndefined()
    hook.rerender(idle)
    wait(650)
  }
})

it('expands on native proximity, cancels during drag and only exposes the visible pixels to native input', async () => {
  vi.useFakeTimers()
  const host = { ...makeHost(), edgeNear: vi.fn(async () => true) }
  const hook = renderHook((side?: string) => usePeek(host, side, false, false, false), { initialProps: 'left' })
  await act(async () => {})
  act(() => vi.advanceTimersByTime(120))
  expect(hook.result.current).toBeUndefined()
  hook.rerender('')
  host.edgeNear.mockClear()
  await act(async () => vi.advanceTimersByTime(2000))
  expect(host.edgeNear).not.toHaveBeenCalled()
  const image = { width: 4, height: 1, data: new Uint8ClampedArray(16).fill(255) } as ImageData
  expect(maskRows(4, 1, image, { left: -3, top: 0, width: 4, height: 1 })).toEqual([[0, 1]])
  expect(maskRows(4, 1, image, { left: 3, top: 0, width: 4, height: 1 })).toEqual([[3, 4]])
})

it.each([true, false])('recovers a lost mouseleave only on X11 (trackDrag=%s)', async trackDrag => {
  vi.useFakeTimers()
  let inside = true
  const host = {
    ...makeHost(), status: async () => ({ ...desktop, trackDrag }),
    edgeNear: vi.fn(async (_right: boolean, expanded: boolean) => expanded && inside),
  }
  await act(async () => { render(<FloatingPet host={host} pet={pets[0]} />) })
  const touch = screen.getByLabelText('摸摸小白的头')
  const stage = () => screen.getByRole('main').dataset.peek
  const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))
  fireEvent.keyDown(touch, { key: 'ContextMenu' })
  await act(async () => fireEvent.click(screen.getByRole('button', { name: '边缘探头' })))
  expect(stage()).toBe('left')
  await act(async () => { fireEvent.mouseEnter(touch) })
  await wait(130)
  expect(stage()).toBeUndefined()
  await wait(1400)
  expect(host.edgeNear).toHaveBeenCalledWith(false, true)
  expect(stage()).toBeUndefined()

  // Expansion moved the hit region away from the pointer, so there is
  // deliberately no browser leave event. Only the native sample changes.
  inside = false
  await wait(160)
  await wait(450)
  expect(stage()).toBeUndefined()
  await wait(300)
  expect(stage()).toBe(trackDrag ? 'left' : undefined)
  fireEvent.mouseLeave(touch)
  await wait(700)
  expect(stage()).toBe('left')
  if (!trackDrag) return

  // Returning to the collapsed pose can send a second mouseenter at
  // the old local point even though the physical pointer is far away.
  fireEvent.mouseEnter(touch)
  await wait(350)
  expect(stage()).toBe('left')
  await wait(1100)
  expect(stage()).toBe('left')
  inside = true
  fireEvent.mouseEnter(touch)
  await wait(150)
  await wait(130)
  expect(stage()).toBeUndefined()
})

it('ignores a delayed outside sample during interaction, after detach and after unmount', async () => {
  vi.useFakeTimers()
  const leave = vi.fn()
  const host = { ...makeHost(), edgeNear: vi.fn(async () => true) }
  const idle = { side: 'right', busy: false, quiet: false }
  const view = renderHook(({ side, busy, quiet }) =>
    usePeek(host, side, true, busy, quiet, undefined, undefined, leave), { initialProps: idle })
  const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))
  await act(async () => {})
  await wait(130)
  expect(view.result.current).toBeUndefined()
  for (const state of [{ ...idle, busy: true }, { ...idle, quiet: true }, { ...idle, side: '' }, null]) {
    let finish!: (near: boolean) => void
    host.edgeNear.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    await wait(150)
    expect(finish).toBeDefined()
    if (state) view.rerender(state)
    else view.unmount()
    host.edgeNear.mockClear()
    await act(async () => finish(false))
    await wait(1000)
    expect(leave).not.toHaveBeenCalled()
    expect(host.edgeNear).not.toHaveBeenCalled()
    if (state) {
      await act(async () => { view.rerender(idle) })
      await wait(130)
    }
  }
})

it('offers entry and exit via the keyboard menu without a tray', async () => {
  const host = makeHost()
  await act(async () => { render(<FloatingPet host={host} pet={pets[0]} />) })
  const touch = screen.getByLabelText('摸摸小白的头')
  fireEvent.keyDown(touch, { shiftKey: true, key: 'F10' })
  await act(async () => fireEvent.click(screen.getByRole('button', { name: '边缘探头' })))
  expect(screen.getByRole('main').dataset.peek).toBe('left')
  fireEvent.keyDown(touch, { key: 'ContextMenu' })
  await act(async () => fireEvent.click(screen.getByRole('button', { name: '恢复自由位置' })))
  expect(screen.getByRole('main').dataset.peek).toBeUndefined()
  expect(host.edge).toHaveBeenLastCalledWith({ op: 'restore', point: before })
})

async function desktopMenu() {
  vi.useFakeTimers()
  vi.mocked(invoke).mockResolvedValue({
    prefs: standard, ability: null, social: false, reduced: false, pauseUntil: 0,
  })
  const host = { ...makeHost(), life: true, petControl: async () => {} }
  await act(async () => { render(<FloatingPet host={host} pet={pets[0]} />) })
  const open = () => fireEvent.contextMenu(screen.getByLabelText('摸摸小白的头'))
  const choose = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
  const home = async () => {
    open()
    choose('桌面管理')
    await act(async () => choose('回放置点'))
  }
  return { host, open, choose, home }
}

it.each(['贴边驻留', '边缘探头'])('restores the free position on desktop Home from %s even after a late edge check', async mode => {
  const { host, open, choose, home } = await desktopMenu()
  open()
  await act(async () => choose(mode))
  let finish!: (result: EdgeReply) => void
  host.edge.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  await act(async () => vi.advanceTimersByTime(3000))
  expect(finish).toBeDefined()
  host.edge.mockClear()
  await home()
  await act(async () => finish({ ...reply, before: position }))
  await act(async () => vi.advanceTimersByTime(4800))
  expect(host.edge.mock.calls).toEqual([[{ op: 'restore', point: before }]])
  expect(invoke).not.toHaveBeenCalledWith('life_control', { action: 'home' })
  open()
  expect(screen.queryByRole('button', { name: '恢复自由位置' })).toBeNull()
})

it('keeps native desktop Home for a freely placed pet', async () => {
  const { host, home } = await desktopMenu()
  await home()
  expect(invoke).toHaveBeenCalledWith('life_control', { action: 'home' })
  expect(host.edge).not.toHaveBeenCalled()
})

it('returns to the original point if Home is requested before the first docking reply', async () => {
  const { host, open, choose, home } = await desktopMenu()
  let finish!: (result: EdgeReply) => void
  host.edge.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  open()
  await act(async () => choose('贴边驻留'))
  await home()
  await act(async () => finish(reply))
  await act(async () => vi.advanceTimersByTime(4800))
  expect(host.edge).toHaveBeenLastCalledWith({ op: 'restore', point: before })
  expect(host.edge).toHaveBeenCalledTimes(2)
})

it('defaults to peek for new pets only and remembers declining the legacy offer per pet', () => {
  localStorage.setItem('ai-fairy:dock:v1:old', JSON.stringify({ mode: 'free', side: 'left', snap: 'free' }))
  const old = renderHook(() => useDockSettings('old'))
  expect(old.result.current.offer).toBe(true)
  expect(old.result.current.value.snap).toBe('free')
  act(() => old.result.current.update({ snap: 'free' }))
  old.unmount()
  const saved = renderHook(() => useDockSettings('old')).result.current
  expect(saved.offer).toBe(false)
  expect(saved.value).toMatchObject({ side: 'left', snap: 'free' })
  expect(renderHook(() => useDockSettings('new')).result.current.value.snap).toBe('peek')
  expect(readDock('{').snap).toBe('free')
})

it('checks a final sample even before the hint, consuming each release exactly once', async () => {
  vi.useFakeTimers()
  const host = makeHost()
  const view = renderHook(() => useDock('new', host, desktop, false, true, 'layout'))
  await act(async () => {})
  act(() => view.result.current.detach())
  host.edge.mockResolvedValueOnce({ ...reply, right: true, gap: 20 })
  await act(async () => {
    const snap = view.result.current.tryDock()
    expect(await view.result.current.tryDock()).toBeUndefined()
    expect(await snap).toBe(true)
  })
  expect(view.result.current.mode).toBe('peek')
})

it.each([{ gap: 33 }, { joined: true }, { display: '1920,0' }, { point: { ...before, monitor: 'other' } }])(
  'does not trust an armed hint after a final move to %o', async last => {
    const host = makeHost()
    const view = renderHook(() => useDock('new', host, desktop, false, true, 'layout'))
    act(() => view.result.current.detach())
    await act(async () => {})
    expect(view.result.current.armed).toBe(false)
    host.edge.mockResolvedValueOnce({ ...reply, ...last })
    expect(await view.result.current.tryDock()).toBe(false)
  })

it('bounds a stalled final read and invalidates late releases when the gesture changes', async () => {
  vi.useFakeTimers()
  const host = makeHost()
  const view = renderHook(() => useDock('new', host, desktop, false, true, 'layout'))
  await act(async () => {})
  act(() => view.result.current.detach())
  host.edge.mockImplementationOnce(() => new Promise(() => {}))
  const pending = view.result.current.tryDock()
  await act(async () => vi.advanceTimersByTime(350))
  expect(await pending).toBe(false)
  act(() => view.result.current.detach())
  const late = view.result.current.tryDock()
  act(() => view.result.current.detach())
  expect(await late).toBeUndefined()
  expect(view.result.current.mode).toBe('free')
})

it('holds a fast arrival on the struck side without changing slow snap or seeking a new slot', async () => {
  vi.useFakeTimers()
  const host = makeHost()
  const settings = renderHook(() => useDockSettings('codex'))
  act(() => settings.result.current.update({ snap: 'free', side: 'right' }))
  const edge = { ...reply, gap: 0 }
  host.edge.mockResolvedValue(edge)
  const view = renderHook(() => useDock('codex', host, desktop, false, false, 'original'))
  await act(async () => view.result.current.enter(edge, 3))
  expect(view.result.current.peek).toBe('left')
  expect(view.result.current.active).toBe(true)
  expect(settings.result.current.value).toMatchObject({ mode: 'free', snap: 'free', side: 'right' })
  expect(host.edge).not.toHaveBeenCalled()
  await act(async () => view.result.current.select('free'))
  expect(view.result.current.active).toBe(false)
  expect(host.edge).toHaveBeenLastCalledWith({ op: 'restore', point: before })
  await act(async () => view.result.current.enter(edge, 3))
  act(() => view.result.current.detach())
  expect(view.result.current.peek).toBeUndefined()
  await act(async () => view.result.current.enter(edge, 3))
  const peekHost = { ...host, edgeNear: vi.fn(async () => false) }
  const peek = renderHook((near: boolean) => usePeek(peekHost, 'left', false, false, false, undefined, near),
    { initialProps: false })
  act(() => view.result.current.observe({ requestId: 2, near: null }))
  expect(view.result.current.wall).toEqual({ requestId: 3, near: false })
  act(() => view.result.current.observe({ requestId: 3, near: true }))
  peek.rerender(view.result.current.wall!.near)
  act(() => vi.advanceTimersByTime(9000))
  expect(peek.result.current).toBeUndefined()
  expect(peekHost.edgeNear).not.toHaveBeenCalled()
  expect(host.edge.mock.calls).toEqual([[{ op: 'restore', point: before }]])
  act(() => view.result.current.observe({ requestId: 3, near: null }))
  expect(view.result.current.active).toBe(false)
  expect(view.result.current.reason).toContain('全身可见')
})
