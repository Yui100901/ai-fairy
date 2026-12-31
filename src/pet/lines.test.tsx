// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { defaults } from '../profiles/model'
import { RuntimeEnvironment, pageEnvironment } from '../runtime/environment'
import { useWindowLines, type LinePhase } from './lines'

afterEach(cleanup)
it('emits once per stage and ignores a previous throw, stale revision, expired or retired reply', () => {
  const pet = defaults().pets[0]!
  const bus = { onmessage: (_event: { data: unknown }) => {}, postMessage: vi.fn(), close: vi.fn() }
  const env = { ...pageEnvironment, now: () => 100, channel: () => bus as unknown as BroadcastChannel }
  const render = renderHook(({ phase, muted, revision }: { phase?: LinePhase; muted?: boolean; revision?: number }) =>
    useWindowLines({ ...pet, revision: revision ?? 1 }, true, true, phase, !!muted), {
    initialProps: { phase: { stage: 'release', round: 5 } },
    wrapper: ({ children }) => <RuntimeEnvironment.Provider value={env}>{children}</RuntimeEnvironment.Provider>,
  })
  const issued = () => bus.postMessage.mock.calls.map(([m]) => m).filter(m => m.type === 'interaction')
  const respond = (id: string, expires = 500) => act(() => bus.onmessage({ data: {
    type: 'show', textOnly: true, action: 'idle', interactionId: id, message: '碰！', member: 0, expires,
  } }))
  const release = issued()[0]!.eventId
  expect(Object.keys(issued()[0]!)).not.toContain('text')
  render.rerender({ phase: { stage: 'collision', round: 5 } })
  render.rerender({ phase: { stage: 'collision', round: 5 } })
  expect(issued()).toHaveLength(2)
  const impact = issued()[1]!.eventId
  respond(release)
  respond(impact, 100)
  expect(render.result.current.cue).toBeUndefined()
  respond(impact)
  expect(render.result.current.cue?.message).toBe('碰！')
  render.rerender({})
  expect(bus.postMessage).toHaveBeenCalledWith({ type: 'retire', eventId: impact })
  respond(impact)
  expect(render.result.current.cue).toBeUndefined()
  render.rerender({ muted: true })
  act(() => { render.result.current.detail('curious', 8, 'tail') })
  expect(issued()).toHaveLength(2)
  render.rerender({ revision: 2 })
  respond(impact)
  expect(render.result.current.cue).toBeUndefined()
})
