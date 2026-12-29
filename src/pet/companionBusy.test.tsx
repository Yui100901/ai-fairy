// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { defaults } from '../profiles/model'
import { useWindowReaction } from './reactions'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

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
