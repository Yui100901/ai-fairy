// @vitest-environment jsdom
import { act, cleanup, fireEvent, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useTypingEcho, useTypingPulse } from './typing'

const send = vi.fn()
const close = vi.fn()
const channels = new Set<TestBus>()
class TestBus {
  onmessage?: (e: { data: unknown }) => void
  constructor() { channels.add(this) }
  postMessage(data: unknown) {
    send(data)
    for (const peer of channels) if (peer !== this) peer.onmessage?.({ data })
  }
  close() { channels.delete(this); close() }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('BroadcastChannel', TestBus)
})
afterEach(() => {
  cleanup()
  channels.clear()
  document.body.replaceChildren()
  vi.useRealTimers()
  vi.clearAllMocks()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('publishes only a coarse pulse from ordinary app fields, never from password or shortcut input', () => {
  const source = renderHook((allowed: boolean) => useTypingPulse(allowed), { initialProps: false })
  const target = renderHook(() => useTypingEcho(true))
  const editor = document.createElement('textarea')
  const secret = document.createElement('input')
  secret.type = 'password'
  document.body.append(editor, secret)
  fireEvent.keyDown(editor)
  source.rerender(true)
  fireEvent.keyDown(secret)
  fireEvent.keyDown(editor, { ctrlKey: true })
  fireEvent.keyDown(editor, { repeat: true })
  fireEvent.keyDown(document.body)
  expect(send).not.toHaveBeenCalled()
  const press = () => fireEvent.keyDown(editor, { key: 'a', code: 'KeyA' })
  press()
  press()
  expect(send.mock.calls).toEqual([[true]])
  expect(target.result.current).toBe(true)
  for (let i = 0; i < 8; i++) {
    act(() => vi.advanceTimersByTime(400))
    press()
    expect(vi.getTimerCount()).toBe(1)
  }
  expect(send.mock.calls).toEqual(Array(9).fill([true]))
  act(() => vi.advanceTimersByTime(851))
  expect(target.result.current).toBe(false)
  expect(vi.getTimerCount()).toBe(0)
  source.rerender(false)
  target.unmount()
  expect(close).toHaveBeenCalledTimes(2)
  expect(channels.size).toBe(0)
})

it('ignores stale and malformed signals and drops activity while hidden or busy', () => {
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  const view = renderHook(({ allowed, serial }) => useTypingEcho(allowed, serial),
    { initialProps: { allowed: true, serial: 1 } })
  const stale = [...channels][0]!
  act(() => stale.onmessage?.({ data: { text: 'no' } }))
  expect(view.result.current).toBe(false)
  hidden.mockReturnValue(true)
  view.rerender({ allowed: true, serial: 2 })
  expect(view.result.current).toBe(false)
  hidden.mockReturnValue(false)
  view.rerender({ allowed: true, serial: 3 })
  expect(view.result.current).toBe(true)
  view.rerender({ allowed: false, serial: 4 })
  expect(view.result.current).toBe(false)
  view.rerender({ allowed: true, serial: 4 })
  act(() => stale.onmessage?.({ data: true }))
  expect(view.result.current).toBe(false)
  expect(vi.getTimerCount()).toBe(0)
})

it('withdraws desktop rhythm while local typing stays on and ignores old pulses after a regrant', () => {
  const hook = renderHook(({ desktop, pulse }) => useTypingEcho(true, pulse, true,
    { owner: 'pet-a', revision: '1', desktop }), { initialProps: { desktop: true, pulse: 1 } })
  hook.rerender({ desktop: true, pulse: 2 })
  expect(hook.result.current).toBe(true)
  hook.rerender({ desktop: false, pulse: 3 })
  expect(hook.result.current).toBe(false)
  hook.rerender({ desktop: true, pulse: 0 })
  hook.rerender({ desktop: true, pulse: 2 })
  expect(hook.result.current).toBe(false)
  act(() => [...channels][0]!.onmessage?.({ data: true }))
  expect(hook.result.current).toBe(true)
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
  fireEvent(document, new Event('visibilitychange'))
  expect(hook.result.current).toBe(false)
  expect(vi.getTimerCount()).toBe(0)
})

it('keeps the two permissions separate and clears the previous source on a switch', () => {
  const hook = renderHook(({ serial, local }) => useTypingEcho(true, serial, local),
    { initialProps: { serial: 0, local: false } })
  expect(channels.size).toBe(0)
  hook.rerender({ serial: 350, local: false })
  expect(hook.result.current).toBe(true)
  expect(channels.size).toBe(0)
  hook.rerender({ serial: 350, local: true })
  expect(channels.size).toBe(1)
  expect(hook.result.current).toBe(false)
  act(() => [...channels][0]!.onmessage?.({ data: true }))
  expect(hook.result.current).toBe(true)
  hook.rerender({ serial: 350, local: false })
  expect(hook.result.current).toBe(false)
  expect(channels.size).toBe(0)
  expect(vi.getTimerCount()).toBe(0)
})
