// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import fixture from '../../schemas/ai-fairy-actions-v1.story.json'
import { validateActionLibrary } from '../appearance/actionProtocol'
import type { Desktop } from '../desktop'
import type { StoryApi } from '../play/story'
import { pets } from '../preview/model'
import { FloatingPet } from './FloatingPet'

afterEach(() => {
  cleanup()
  localStorage.clear()
  vi.unstubAllGlobals()
})

it('expands a peeking actor only for its question and drops a simultaneous optional reply', async () => {
  const parsed = validateActionLibrary(fixture)
  if (!parsed.ok) throw Error(parsed.diagnostics[0]?.message)
  const segment = parsed.value.composites[0]!.segments[0]!
  let reply!: Bus
  class Bus {
    constructor(name: string) { if (name.includes(':reply:')) reply = this }
    onmessage?: (event: MessageEvent) => void
    postMessage() {}
    close() {}
  }
  vi.stubGlobal('BroadcastChannel', Bus)
  let start = (_session: number) => {}
  const before = { monitor: 'primary', x: .5, y: .5 }
  const point = { ...before, x: 1 }
  const poll = vi.fn<StoryApi['poll']>(async (session, message) => message ? null : {
    ticket: { session, round: 1, segment: 0 }, source: 'picnic', revision: 0, elapsed: 500, segment, slot: 0,
  })
  const host = {
    interaction: vi.fn(async () => {}),
    story: { watch: async (wake: (id: number) => void) => { start = wake; return () => {} }, poll },
    edge: async () => ({ before, point, right: true, gap: 0 }),
    status: async () => ({ mode: 'desktop' as const, canPosition: true, tray: false }),
    list: async () => [], watch: async () => () => {}, show: async () => {}, drag: async () => {},
  } satisfies Desktop
  const pet = pets[0]
  localStorage.setItem('ai-fairy:dock:v1:' + pet.id, JSON.stringify({
    mode: 'peek', side: 'auto', snap: 'free', free: before, position: { point, right: true },
  }))
  await act(async () => { render(<FloatingPet host={host} pet={pet} />) })
  expect(screen.getByRole('main').dataset.peek).toBe('right')
  await act(async () => start(17))
  expect(screen.getByRole('main').dataset.peek).toBeUndefined()
  expect(host.interaction).toHaveBeenCalledWith(true, true)
  act(() => reply.onmessage?.(new MessageEvent('message', { data: {
    member: 0, round: 3, expires: Date.now() + 1000, action: 'core:happy', sourceId: 'builtin',
  } })))
  await act(async () => fireEvent.click(screen.getByRole('button', { name: '2 · 藏好' })))
  expect(poll).toHaveBeenLastCalledWith(17, {
    ticket: { session: 17, round: 1, segment: 0 }, input: { kind: 'answer', id: 'hide' },
  })
  expect(host.interaction).toHaveBeenCalledWith(false, false)
  expect(screen.getByRole('main').dataset.peek).toBe('right')
})
