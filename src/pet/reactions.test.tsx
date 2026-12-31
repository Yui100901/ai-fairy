// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { fixture } from '../../tests/quotaFixture'
import { defaults } from '../profiles/model'
import { useWindowReaction } from './reactions'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it('accepts native tickets only for its revision and ignores quota broadcasts and old clear messages', async () => {
  let send!: (payload: unknown) => void
  vi.stubGlobal('BroadcastChannel', class {
    onmessage?: (event: MessageEvent) => void
    constructor(name: string) {
      if (name.includes('reactions')) send = data => this.onmessage?.(new MessageEvent('message', { data }))
    }
    postMessage() {}
    close() {}
  })
  const target = defaults().pets[0]!
  const { reminders, pet } = fixture()
  const busy = { current: false }
  const ui = renderHook(({ blocked }) => useWindowReaction(target, blocked, busy, reminders),
    { initialProps: { blocked: false } })
  const offer = { kind: 'offer', id: target.id, revision: target.revision, ticket: 51 } as const
  act(() => send({ ...offer, action: 'urgent', percent: 10 }))
  expect(ui.result.current).toBeUndefined()
  act(() => pet({ ...offer, revision: 999 }))
  expect(reminders.respond).toHaveBeenLastCalledWith(51, false)
  act(() => pet(offer))
  expect(reminders.respond).toHaveBeenLastCalledWith(51, true)
  expect(ui.result.current).toBeUndefined()
  act(() => pet({ ...offer, kind: 'show', level: 'urgent', motion: 'happy', percent: 8,
    item: null, expires: Date.now() + 4500, voiceUntil: null }))
  expect(ui.result.current).toMatchObject({ action: 'happy', message: '额度还剩 8%' })
  act(() => pet({ kind: 'clear', ticket: 50, id: target.id }))
  expect(ui.result.current).toBeTruthy()
  act(() => pet({ kind: 'clear', ticket: 51, id: target.id }))
  expect(ui.result.current).toBeUndefined()
  busy.current = true
  act(() => pet({ ...offer, ticket: 52 }))
  expect(reminders.respond).toHaveBeenLastCalledWith(52, false)
  busy.current = false
  ui.rerender({ blocked: true })
  act(() => pet({ ...offer, ticket: 53 }))
  expect(reminders.respond).toHaveBeenLastCalledWith(53, false)
  expect(reminders.attach).toHaveBeenCalledOnce()
})
