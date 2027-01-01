// @vitest-environment jsdom
import { act, cleanup, fireEvent, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Desktop } from '../desktop'
import { useMemberPlacement, type MemberDrag } from './memberPlacement'

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

const pressed = { pointerId: 5, button: 0, buttons: 1, isPrimary: true }
const released = { ...pressed, buttons: 0 }
const layout = (left: number) => ({
  width: 600, height: 220, members: [{ left, top: 0, size: 164 }, { left: 300, top: 0, size: 80 }],
})

async function setup() {
  let cursor = 20
  let pending: (() => void) | undefined
  const reads: number[] = []
  const interaction = vi.fn(async (_active: boolean) => {})
  const placeMembers = vi.fn(async (drag?: MemberDrag): Promise<ReturnType<typeof layout> | null> => {
    if (!drag) return layout(0)
    const point = cursor
    reads.push(point)
    if (point === 20) await new Promise<void>(resolve => { pending = resolve })
    return layout(point)
  })
  const host = { interaction, placeMembers, show: vi.fn(), drag: vi.fn(), watch: vi.fn(), list: vi.fn() } satisfies Desktop
  const hook = renderHook((revision: string) => useMemberPlacement(host, revision !== 'disabled', revision),
    { initialProps: 'group' })
  await act(async () => {})
  const surface = document.body
  const begin = (member?: number, started?: () => void, mouse = false) => {
    const finish = vi.fn()
    hook.result.current.start!(pressed.pointerId, surface,
      { member, anchor: [0.5, 0.5], ...(mouse && { mouse: true as const }) }, finish, started)
    return finish
  }
  return {
    ...hook, interaction, placeMembers, surface, begin, reads,
    at: (point: number) => { cursor = point },
    resume: () => act(async () => { pending?.() }),
    left: () => hook.result.current.layout?.members[0]?.left,
  }
}

it('locks the last pending native sample on a quick release and forgets coalesced moves', async () => {
  const view = await setup()
  const started = vi.fn()
  const finish = view.begin(0, started)
  view.at(40)
  fireEvent.pointerMove(window, pressed)
  view.at(60)
  fireEvent.pointerUp(window, released)
  expect(finish).toHaveBeenCalledWith(true)
  expect(view.interaction).toHaveBeenLastCalledWith(false)
  view.at(400)
  fireEvent.pointerMove(window, released)
  await view.resume()
  expect(view.reads).toEqual([20])
  expect(view.left()).toBe(20)
  expect(started).not.toHaveBeenCalled()
  expect(finish).toHaveBeenCalledOnce()
  view.unmount()
  expect(vi.getTimerCount()).toBe(0)
})

it.each([0, 1, undefined])('takes an immediate release sample for member or handle %s when idle', async member => {
  const view = await setup()
  const started = vi.fn()
  const finish = view.begin(member, started)
  expect(started).not.toHaveBeenCalled()
  await view.resume()
  expect(started).toHaveBeenCalledOnce()
  view.at(40)
  await act(async () => { fireEvent.pointerMove(window, pressed) })
  view.at(60)
  fireEvent.pointerUp(window, released)
  view.at(400)
  await act(async () => {})
  expect(view.reads).toEqual([20, 40, 60])
  expect(view.left()).toBe(60)
  expect(started).toHaveBeenCalledOnce()
  expect(view.placeMembers).toHaveBeenLastCalledWith({ member, anchor: [0.5, 0.5] })
  expect(finish).toHaveBeenCalledOnce()
})

it.each([0, 1, undefined])('keeps the last held X11 mouse point on release for %s', async member => {
  const view = await setup()
  const started = vi.fn()
  const finish = view.begin(member, started, true)
  await view.resume()
  view.at(40)
  await act(async () => { fireEvent.pointerMove(window, pressed) })
  view.at(400)
  await act(async () => { fireEvent.pointerUp(window, released) })
  expect(view.reads).toEqual([20, 40])
  expect(view.left()).toBe(40)
  expect(started).toHaveBeenCalledOnce()
  expect(finish).toHaveBeenCalledExactlyOnceWith(true)
  expect(view.interaction).toHaveBeenLastCalledWith(false)
})

it('does not start or land a member when GTK samples after mouse-up', async () => {
  const view = await setup()
  const started = vi.fn()
  view.placeMembers.mockResolvedValueOnce(null)
  const finish = view.begin(1, started, true)
  await act(async () => {})
  await act(async () => { fireEvent.pointerMove(window, pressed) })
  await act(async () => { fireEvent.pointerUp(window, released) })
  expect(view.left()).toBe(0)
  expect(view.reads).toEqual([])
  expect(started).not.toHaveBeenCalled()
  expect(finish).toHaveBeenCalledExactlyOnceWith(false)
  expect(view.interaction).toHaveBeenLastCalledWith(false)
})

it.each(['buttons', 'cancel', 'capture', 'disable', 'remove', 'close', 'blur'])('drops a late result on %s', async reason => {
  const view = await setup()
  const finish = view.begin(1)
  fireEvent.pointerMove(window, { ...released, pointerId: 6 })
  expect(finish).not.toHaveBeenCalled()
  if (reason === 'buttons') fireEvent.pointerMove(window, released)
  if (reason === 'cancel') fireEvent.pointerCancel(window, pressed)
  if (reason === 'capture') fireEvent.lostPointerCapture(view.surface, pressed)
  if (reason === 'disable') view.rerender('disabled')
  if (reason === 'remove') view.rerender('one-less-copy')
  if (reason === 'close') view.unmount()
  if (reason === 'blur') fireEvent.blur(window)
  expect(finish).toHaveBeenCalledWith(false)
  expect(view.interaction).toHaveBeenLastCalledWith(false)
  view.at(400)
  fireEvent.pointerMove(window, pressed)
  fireEvent.pointerUp(window, released)
  await view.resume()
  expect(view.reads).toEqual([20])
  expect(view.left()).not.toBe(20)
  expect(finish).toHaveBeenCalledOnce()
})

it('keeps the second drag in control when a released drag returns late', async () => {
  const view = await setup()
  const first = view.begin(0)
  fireEvent.pointerUp(window, released)
  view.at(60)
  const second = view.begin(1)
  await view.resume()
  expect(view.left()).toBe(60)
  expect(view.interaction).toHaveBeenLastCalledWith(true)
  expect(first).toHaveBeenCalledOnce()
  expect(second).not.toHaveBeenCalled()
  view.at(90)
  await act(async () => { fireEvent.pointerUp(window, released) })
  expect(view.left()).toBe(90)
  expect(second).toHaveBeenCalledOnce()
})
