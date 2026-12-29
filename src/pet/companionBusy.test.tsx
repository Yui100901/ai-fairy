// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { defaults } from '../profiles/model'
import { useReactionDisplay, useWindowReaction } from './reactions'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

it('sends only the anonymous work phase and never re-sends a result on reconnect', async () => {
  const sent: unknown[] = []
  const channels: Bus[] = []
  class Bus {
    constructor(readonly name: string) { channels.push(this) }
    onmessage?: (event: MessageEvent) => void
    postMessage(data: unknown) { sent.push(data) }
    close() {}
  }
  vi.stubGlobal('BroadcastChannel', Bus)
  const pet = defaults().pets[0]!
  const terminal = { action: 'work-done' as const, invite: true, percent: 42, task: 5, code: 'private' }
  const view = renderHook((visible: boolean) => useReactionDisplay(pet, terminal, visible, vi.fn()),
    { initialProps: true })
  await act(async () => {})
  expect(sent).toEqual([{ id: pet.id, revision: pet.revision, action: 'work-done' }])
  expect(channels.some(c => c.name.includes('work-ready'))).toBe(false)
  view.rerender(false)
  view.rerender(true)
  await act(async () => {})
  expect(sent).toHaveLength(2)
  expect(sent[1]).toMatchObject({ action: 'clear' })
})

it('drops optional work replies during a desktop reservation without replaying on release', () => {
  let bus!: Bus
  class Bus {
    constructor(name: string) { if (name.includes('reactions')) bus = this }
    onmessage?: (event: MessageEvent) => void
    close() {}
  }
  vi.stubGlobal('BroadcastChannel', Bus)
  const pet = defaults().pets[0]!
  const busy = { current: true }
  const { result, rerender } = renderHook(() => useWindowReaction(pet, false, busy))
  const receive = (action: string) => act(() => bus.onmessage?.(new MessageEvent('message', {
    data: { id: pet.id, revision: pet.revision, action },
  })))
  receive('buddy-cheer')
  expect(result.current).toBeUndefined()
  busy.current = false
  rerender()
  expect(result.current).toBeUndefined()
  receive('buddy-comfort')
  expect(result.current?.action).toBe('listening')
  busy.current = true
  receive('work-waiting')
  expect(result.current?.level).toBe('work-waiting')
})
