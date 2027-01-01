// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import fixture from '../../schemas/ai-fairy-actions-v1.story.json'
import { validateActionLibrary } from '../appearance/actionProtocol'
import type { CatalogItem } from '../appearance/catalog'
import { defaults } from '../profiles/model'
import { beatAt, prepareSingle } from '../runtime/single'
import { startStory, type StoryApi, type StoryFrame } from '../play/story'
import { StoryChoice, useStory } from './StoryChoice'

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }))
vi.mock('@tauri-apps/api/core', () => ({ invoke, isTauri: () => false }))
vi.mock('../social/firstFrame', () => ({ visibleFrame: () => true }))
afterEach(() => { cleanup(); vi.resetAllMocks(); vi.useRealTimers() })

function single() {
  const parsed = validateActionLibrary(structuredClone(fixture))
  if (!parsed.ok) throw Error(parsed.diagnostics[0]!.path)
  const composite = parsed.value.composites[0]!
  return { sourceId: 'picnic', sourceKind: 'library', actionId: composite.id, version: 1, slots: 1,
    entries: ['shortcut'], tags: [], broadcast: false, name: composite.name, kind: 'composite', composite } satisfies CatalogItem
}

it('limits a local shortcut to the current question and checks bodies on unchosen branches too', async () => {
  const item = single()
  const pet = defaults().pets[0]!
  const play = await prepareSingle(item, pet, 'shortcut', false, async (_, __, id) => id)
  expect(play.respond!('start', 499, { answer: 'hide' })).toBeUndefined()
  expect(play.respond!('start', 4500, { answer: 'hide' })).toBeUndefined()
  expect(play.respond!('start', 500, { answer: 'forged' })).toBeUndefined()
  expect(beatAt(play, 5000)?.message).toBe('分你一半！')
  const answered = play.respond!('start', 500, { answer: 'hide' })!
  expect(beatAt(answered, 5000)?.message).toBe('先收好。')
  expect(play.respond!('start', 500, { answer: 'offer' })).toBeUndefined()
  expect(answered.path?.[0]?.choice).toBeUndefined()
  item.composite.segments[2]!.steps[0]!.action = 'picnic:missing'
  await expect(prepareSingle(item, pet, 'shortcut', false, async (_, __, id) =>
    id === 'picnic:missing' ? undefined : id)).rejects.toThrow('缺少动作素材')
})

it.each([['1', 'offer'], ['2', 'hide'], ['Escape', null]] as const)('accepts keyboard %s only once', (key, id) => {
  const choice = single().composite.segments[0]!.choice!
  const answer = vi.fn()
  render(<StoryChoice question={{ key: '1', choice, answer }} />)
  const button = screen.getByRole('button', { name: '1 · 分享' })
  expect(document.activeElement).toBe(button)
  fireEvent.keyDown(button, { key })
  fireEvent.click(button)
  fireEvent.doubleClick(button)
  expect(answer.mock.calls).toEqual([[id]])
})

it.each([['2', 'hide'], ['Escape', null]] as const)('keeps %s local to a focused question even outside the buttons', (key, id) => {
  const choice = single().composite.segments[0]!.choice!
  const answer = vi.fn()
  render(<><button>Elsewhere</button><StoryChoice question={{ key: '1', choice, answer }} /></>)
  const group = screen.getByRole('group', { name: choice.question })
  const outside = screen.getByRole('button', { name: 'Elsewhere' })
  outside.focus()
  fireEvent.keyDown(outside, { key })
  expect(answer).not.toHaveBeenCalled()

  // A click on text or padding focuses the nearest focusable ancestor.
  // The group must accept that focus without becoming an extra Tab stop.
  group.focus()
  expect(document.activeElement).toBe(group)
  expect(group.tabIndex).toBe(-1)
  fireEvent.keyDown(group, { key, ctrlKey: true })
  fireEvent.keyDown(group, { key, repeat: true })
  expect(answer).not.toHaveBeenCalled()
  fireEvent.keyDown(group, { key })
  fireEvent.click(screen.getByRole('button', { name: '1 · 分享' }))
  expect(answer.mock.calls).toEqual([[id]])
})

it('makes the scheduler claim once after successful preflight and never plays on refusal', async () => {
  const claim = vi.fn(() => false)
  invoke.mockRejectedValueOnce('伙伴缺席')
  expect(await startStory('picnic/picnic:duet', ['codex', 'antigravity'], claim)).toBe(false)
  expect(claim).not.toHaveBeenCalled()
  invoke.mockResolvedValueOnce(42)
  expect(await startStory('picnic/picnic:duet', ['codex', 'antigravity'], claim)).toBe(false)
  expect(claim).toHaveBeenCalledOnce()
  expect(invoke).toHaveBeenCalledTimes(2)
  invoke.mockResolvedValueOnce(43)
  expect(await startStory('picnic/picnic:snack', ['codex'], () => true)).toBe(true)
  expect(invoke).toHaveBeenLastCalledWith('story_begin', { token: 43 })
})

it('reserves the window without playing zero-time steps until the shared clock starts', async () => {
  vi.useFakeTimers()
  let wake = (_session: number) => {}
  const segment = single().composite.segments[0]!
  segment.steps.push(
    { id: 'intro', slot: 0, atMs: 0, durationMs: 800, kind: 'dialogue', text: '接力开始！' },
    { id: 'star', slot: 0, atMs: 0, durationMs: 800, kind: 'prop', prop: 'star' },
  )
  let elapsed: number | null = null
  let round = 1
  const poll = vi.fn<StoryApi['poll']>(async (session): Promise<StoryFrame> => ({
    ticket: { session, segment: 0, round }, source: 'picnic', revision: 1, slot: 0, elapsed, segment,
  }))
  const api: StoryApi = { watch: async start => { wake = start; return () => {} }, poll }
  const root = { current: null }
  const hook = renderHook((blocked: boolean) => useStory(api, 1, root, blocked, false), { initialProps: false })
  await act(async () => wake(17))
  await act(async () => vi.advanceTimersByTime(160))
  expect(poll).toHaveBeenLastCalledWith(17, {
    ticket: { session: 17, segment: 0, round: 1 }, input: { kind: 'ready' },
  })
  expect(hook.result.current).toEqual({ active: true })

  elapsed = 0
  await act(async () => vi.advanceTimersByTime(80))
  expect(hook.result.current.frame).toMatchObject({
    action: 'picnic:bite', message: '接力开始！', prop: { kind: 'star' },
  })

  round++
  elapsed = null
  await act(async () => vi.advanceTimersByTime(80))
  expect(hook.result.current).toEqual({ active: true })
  hook.rerender(true)
  expect(poll).toHaveBeenLastCalledWith(17, {
    ticket: { session: 17, segment: 0, round: 2 }, input: { kind: 'refuse' },
  })
  expect(hook.result.current.active).toBe(false)
})

it('does not transfer a stale answer to a replacement session and refuses when interrupted', async () => {
  vi.useFakeTimers()
  let wake = (_session: number) => {}
  const segment = single().composite.segments[0]!
  const poll = vi.fn<StoryApi['poll']>(async (session): Promise<StoryFrame> => ({
    ticket: { session, segment: 0, round: 1 }, source: 'picnic', revision: 1, slot: 0, elapsed: 1000, segment,
  }))
  const api: StoryApi = { watch: async start => { wake = start; return () => {} }, poll }
  const ref = { current: null }
  const hook = renderHook((blocked: boolean) => useStory(api, 1, ref, blocked, false), { initialProps: false })
  expect(poll).not.toHaveBeenCalled()
  await act(async () => wake(1))
  const old = hook.result.current.question!
  expect(old.choice.question).toBe('饼干怎么办？')
  await act(async () => wake(2))
  act(() => old.answer('hide'))
  expect(poll).toHaveBeenCalledTimes(2)
  hook.rerender(true)
  expect(hook.result.current.question).toBeUndefined()
  expect(poll).toHaveBeenLastCalledWith(2, { ticket: { session: 2, segment: 0, round: 1 }, input: { kind: 'refuse' } })
  await act(async () => vi.advanceTimersByTime(5000))
  expect(poll).toHaveBeenCalledTimes(3)
})

it('clears the previous choice immediately while the next session is loading', async () => {
  vi.useFakeTimers()
  let wake = (_session: number) => {}
  const segment = single().composite.segments[0]!
  const frame = (session: number): StoryFrame => ({
    ticket: { session, segment: 0, round: 1 }, source: 'picnic', revision: 1, slot: 0, elapsed: 1000, segment,
  })
  let release!: (value: StoryFrame) => void
  const loading = new Promise<StoryFrame>(resolve => { release = resolve })
  const poll = vi.fn<StoryApi['poll']>(async session => session === 2 ? loading : frame(session))
  const api: StoryApi = { watch: async start => { wake = start; return () => {} }, poll }
  const root = { current: null }
  const hook = renderHook(() => useStory(api, 1, root, false, false))
  await act(async () => wake(1))
  const old = hook.result.current.question!
  expect(old.key).toBe('1/1')
  act(() => wake(1))
  expect(hook.result.current.question?.key).toBe(old.key)
  expect(poll).toHaveBeenCalledOnce()

  act(() => wake(2))
  expect(hook.result.current.question).toBeUndefined()
  expect(hook.result.current.frame).toBeUndefined()
  act(() => old.answer('hide'))
  expect(poll).toHaveBeenCalledTimes(2)
  await act(async () => release(frame(2)))
  expect(hook.result.current.question?.key).toBe('2/1')
  await act(async () => hook.result.current.question!.answer('hide'))
  expect(poll).toHaveBeenLastCalledWith(2, {
    ticket: { session: 2, segment: 0, round: 1 }, input: { kind: 'answer', id: 'hide' },
  })
})

it.each(['brief interruption', 'busy on wake', 'outfit change'] as const)(
  'refuses the first poll when its ticket arrives after interruption (%s)', async reason => {
    vi.useFakeTimers()
    let wake = (_session: number) => {}
    const segment = single().composite.segments[0]!
    const frame = (session: number, revision: number): StoryFrame => ({
      ticket: { session, segment: 0, round: 1 }, source: 'picnic', revision, slot: 0, elapsed: 1000, segment,
    })
    const old = { ...frame(1, 1), elapsed: null }
    const revision = reason === 'outfit change' ? 2 : 1
    let release!: (value: StoryFrame) => void
    const loading = new Promise<StoryFrame>(resolve => { release = resolve })
    const poll = vi.fn<StoryApi['poll']>(async (session, message) =>
      message ? null : session === 1 ? loading : frame(session, revision))
    const api: StoryApi = { watch: async start => { wake = start; return () => {} }, poll }
    const root = { current: null }
    const hook = renderHook(state => useStory(api, state.revision, root, state.busy, false), {
      initialProps: { revision: 1, busy: reason === 'busy on wake' },
    })
    act(() => wake(1))
    if (reason === 'brief interruption') hook.rerender({ revision, busy: true })
    await act(async () => vi.advanceTimersByTime(60))
    hook.rerender({ revision, busy: false })
    if (reason === 'outfit change') await act(async () => wake(2))
    else act(() => wake(1)) // A duplicate wake must not erase the interruption.
    await act(async () => release(old))
    expect(poll).toHaveBeenLastCalledWith(1, { ticket: old.ticket, input: { kind: 'refuse' } })
    if (reason !== 'outfit change') {
      expect(hook.result.current).toEqual({ active: false })
      await act(async () => vi.advanceTimersByTime(160))
      expect(poll).toHaveBeenCalledTimes(2)
      await act(async () => wake(2))
    }
    const question = hook.result.current.question!
    expect(question.key).toBe('2/1')
    await act(async () => {
      question.answer('offer')
      question.answer('hide')
    })
    expect(poll).toHaveBeenCalledTimes(4)
    expect(poll).toHaveBeenLastCalledWith(2, {
      ticket: frame(2, revision).ticket, input: { kind: 'answer', id: 'offer' },
    })
  },
)

it('does not refuse twice when the pending poll already carried an answer', async () => {
  vi.useFakeTimers()
  let wake = (_session: number) => {}
  const frame: StoryFrame = {
    ticket: { session: 9, segment: 0, round: 1 }, source: 'picnic', revision: 1, slot: 0, elapsed: 1000,
    segment: single().composite.segments[0]!,
  }
  let release!: (value: StoryFrame) => void
  const loading = new Promise<StoryFrame>(resolve => { release = resolve })
  const poll = vi.fn<StoryApi['poll']>(async (_, message) =>
    !message ? frame : message.input.kind === 'answer' ? loading : null)
  const api: StoryApi = { watch: async start => { wake = start; return () => {} }, poll }
  const root = { current: null }
  const hook = renderHook((blocked: boolean) => useStory(api, 1, root, blocked, false), { initialProps: false })
  await act(async () => wake(9))
  act(() => hook.result.current.question!.answer('hide'))
  hook.rerender(true)
  hook.rerender(false)
  await act(async () => release({ ...frame, segment: { ...frame.segment!, choice: undefined } }))
  expect(hook.result.current).toEqual({ active: false })
  expect(poll.mock.calls.map(([, message]) => message?.input.kind)).toEqual([undefined, 'answer', 'refuse'])
})
