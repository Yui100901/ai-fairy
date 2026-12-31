// @vitest-environment jsdom
import { StrictMode } from 'react'
import { act, cleanup, fireEvent, render, renderHook, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { demoAction, openDemo } from '../../tests/demoHelpers'
import { fresh } from '../calendar/clock'
import { reminderTargets, useDiary, useReminders } from '../calendar/runtime'
import { standard, type Settings } from '../social/model'
import { FloatingPet } from '../pet/FloatingPet'
import { useWindowLines } from '../pet/lines'
import { Workbench } from '../App'
import { pets } from '../preview/model'
import { defaults, type Group } from '../profiles/model'
import { useSpeech } from '../voice/speech'
import { defaultTts } from '../voice/tts'
import { studioApi } from './api'
import { defaultStudio, type Library, type Line, type Scene, type StudioApi } from './model'
import { useLines } from './runtime'
import { pageEnvironment, RuntimeEnvironment } from '../runtime/environment'
import { useSingleScene } from '../runtime/presenter'
import type { RuntimeRules } from '../runtime/rules'
import type { SingleSequence } from '../runtime/single'
import { linePicker } from './scenes'

vi.mock('../pet/groupFrames', () => ({
  useGroupFrames: (_: unknown, frames: { action: string }[]) =>
    frames.map(({ action }) => <canvas data-action={action} />),
}))

class Channel {
  static all = new Set<Channel>()
  static sent: unknown[] = []
  onmessage?: (event: MessageEvent) => void
  constructor(readonly name: string) { Channel.all.add(this) }
  postMessage(data: unknown) {
    if (this.name.startsWith('ai-fairy:lines:')) Channel.sent.push(data)
    for (const other of Channel.all) {
      if (other !== this && other.name === this.name) other.onmessage?.(new MessageEvent('message', { data }))
    }
  }
  close() { Channel.all.delete(this) }
}

beforeEach(() => {
  vi.stubGlobal('BroadcastChannel', Channel)
  vi.useFakeTimers()
})
afterEach(() => {
  cleanup()
  localStorage.removeItem('ai-fairy:calendar:v1:background')
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
  Channel.sent = []
  expect(Channel.all.size).toEqual(0)
})

function phrase(scene: Scene, extra: Partial<Line> = {}): Line {
  return { scene, id: scene, text: scene + ' 台词', priority: 10, weight: 1, cooldown: 0,
    voice: 'silent', audio: 'private-token', ...extra }
}
const library: Library = {
  id: 'lib-sample', name: '星光',
  lines: [phrase('summon'), phrase('head', { action: 'talking' }), phrase('play'), phrase('land'), phrase('idle')],
}

function fixture() {
  const [first, second] = defaults().pets
  const pet = { ...first!, revision: 8, accountRef: 'secret-account',
    dialogue: { voice: 'line' as const, idleSeconds: 10, libraryId: library.id } }
  const loadBook = vi.fn<StudioApi['loadBook']>(async () => library)
  const line = vi.fn()
  const options: Omit<Parameters<typeof useLines>[0], 'speech'> = {
    api: { ...studioApi, loadBook }, tts: defaultTts(), pets: [pet, second!],
    studio: defaultStudio(), open: [pet.id], busy: false, muted: false,
  }
  const setup = (initialProps = options) => renderHook(props => {
    const speech = useSpeech(true, props.tts, props.pets)
    return useLines({ ...props, speech: { ...speech, line } })
  }, { initialProps, wrapper: StrictMode })
  return { options, setup, line, loadBook, pet }
}

const advance = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })

function calendar(open = true) {
  const { options, pet, line, loadBook } = fixture()
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
  const reminder = { ...fresh(pet.id, Date.now() - 55_000), id: 'now', kind: 'delay', minutes: 1,
    action: 'builtin/core:happy', message: '喝水啦' }
  const later = { ...reminder, id: 'later', minutes: 20 }
  localStorage.setItem('ai-fairy:calendar:v1:background', JSON.stringify({ plans: [reminder, later] }))
  const view = renderHook(state => {
    const diary = useDiary('background')
    const speech = useSpeech(true, options.tts, options.pets)
    const settings = { config: { pets: { [pet.id]: { ...standard, paused: state === 'paused' } } } } as Settings
    const open = state === 'recalled' ? [] : options.pets.map(p => p.id)
    const lines = useLines({ ...options, open, muted: state === 'quiet', busy: state === 'busy',
      speech: { ...speech, line }, reminders: reminderTargets(diary, settings) })
    useReminders({ diary, settings, pets: options.pets, eligible: id => open.includes(id),
      busy: state === 'busy' || state === 'quiet', celebrate: lines.celebrate })
    return { diary, ...lines }
  }, { initialProps: open ? 'open' : 'recalled' })
  const hide = (value: boolean) => {
    hidden.mockReturnValue(value)
    fireEvent(document, new Event('visibilitychange'))
  }
  const actions = () => Channel.sent.flatMap(data => {
    const message = data as { type: string; action: string }
    return message.type === 'show' ? [message.action] : []
  })
  return { view, pet, hide, line, loadBook, actions }
}

it('delivers one due sequence to the desktop while hidden without random lines, voice or replay', async () => {
  const { view, pet, hide, line, loadBook, actions } = calendar()
  await advance(5000)
  expect([...Channel.all].map(c => c.name)).toEqual(['ai-fairy:lines:v1:' + pet.id + '/' + pet.revision])
  expect(actions()).toEqual(['core:happy'])
  const claimed = view.result.current.diary.book!.plans[0]!.through
  expect(claimed).toBeTruthy()
  for (let i = 0; i < 3; i++) { hide(false); hide(true) }
  await advance(1200)
  expect(actions()).toEqual(['core:happy', 'core:idle'])
  view.result.current.trigger(pet.id, 'head')
  await advance(30_000)
  hide(false)
  await advance()
  expect(view.result.current.diary.book!.plans[0]!.through).toEqual(claimed)
  expect(actions()).toEqual(['core:happy', 'core:idle'])
  expect(loadBook).not.toHaveBeenCalled()
  expect(line).not.toHaveBeenCalled()
})

it('finishes a foreground reminder on the desktop when the house is hidden between beats', async () => {
  const { hide, actions } = calendar()
  hide(false)
  await advance(5000)
  expect(actions()).toEqual(['core:happy'])
  hide(true)
  await advance(1250)
  expect(actions()).toEqual(['core:happy', 'core:idle'])
})

it('keeps closed actors off the bus and unclaimed until they appear', async () => {
  const { view, actions } = calendar(false)
  await advance(10_000)
  expect(Channel.all.size).toBe(0)
  expect(view.result.current.diary.book!.plans[0]!.through).toBeUndefined()
  view.rerender('open')
  await advance(5000)
  expect(actions()).toEqual(['core:happy'])
})

it.each(['recalled', 'quiet', 'busy', 'paused', 'revoked'])('interrupts a hidden reminder when %s', async reason => {
  const { view, actions } = calendar()
  await advance(5000)
  expect(actions()).toEqual(['core:happy'])
  if (reason === 'revoked') {
    const diary = view.result.current.diary
    act(() => { diary.save({ ...diary.book!, plans: diary.book!.plans.slice(1) }) })
  } else view.rerender(reason)
  expect(Channel.sent).toContainEqual({ type: 'clear' })
  view.rerender('open')
  await advance(10_000)
  expect(actions()).toEqual(['core:happy'])
})

const tea: SingleSequence = {
  sourceId: 'tea', actionId: 'tea:pause', substitute: false, duration: 2200,
  beats: [{ at: 0, action: 'tea:pick' }, { at: 1000, action: 'tea:sip' }],
}
function scheduleTea(scene: Scene, resolve: RuntimeRules['resolve']): RuntimeRules {
  return { revision: 1, candidates: [{
    sourceId: 'tea', actionId: 'tea:pause', ruleId: 'tea:break', enabled: true, allowFallback: false,
    order: 0, weight: 1, priority: 10, event: 'pet.' + scene, cooldownMs: 90000,
    afterMs: scene === 'idle' ? 90000 : 0, petId: 'codex', appearanceId: 'codex',
  }], resolve }
}

it('runs a 90 second library idle without a book and respects inherited zero and false', async () => {
  const { pet, line } = fixture()
  const resolve = vi.fn(async () => tea)
  const rules = scheduleTea('idle', resolve)
  const setup = renderHook(({ idleSeconds, enabled }) => useSingleScene({
    speech: { phase: 'idle', line, stopLine: vi.fn() }, voiceRevision: 1, muted: false, busy: false,
  }, { pet, open: true, blocked: false, rules, preset: { idleSeconds, events: { idle: { enabled } } } }),
  { initialProps: { idleSeconds: 0, enabled: true } })
  await advance(95_000)
  setup.rerender({ idleSeconds: 10, enabled: false })
  await advance(95_000)
  setup.rerender({ idleSeconds: 10, enabled: true })
  await advance(89_999)
  expect(resolve).not.toHaveBeenCalled()
  await advance(1)
  expect(setup.result.current.cue).toMatchObject({ sourceId: 'tea', action: 'tea:pick', message: '' })
  await advance(1000)
  expect(setup.result.current.cue?.action).toBe('tea:sip')
  await advance(1200)
  expect(setup.result.current.cue).toBeUndefined()
  expect(resolve).toHaveBeenCalledOnce()
  expect(line).not.toHaveBeenCalled()
  setup.unmount()
  expect(vi.getTimerCount()).toBe(0)
})

it('cancels a late library rule without spending cooldown and plays one line across all beats', async () => {
  const { pet, line, options } = fixture()
  const resolve = vi.fn<RuntimeRules['resolve']>(async () => tea)
  let finish!: (result: SingleSequence) => void
  resolve.mockImplementationOnce(() => new Promise(done => { finish = done }))
  const rules = scheduleTea('head', resolve)
  const setup = renderHook((blocked: boolean) => useSingleScene({
    api: options.api, speech: { phase: 'idle', line, stopLine: vi.fn() }, voiceRevision: 1, muted: false, busy: false,
  }, { pet, open: false, blocked, rules, libraryId: library.id }), { initialProps: false })
  const head = () => act(async () => { setup.result.current.trigger('head') })
  await head()
  setup.rerender(true)
  await act(async () => { finish(tea) })
  expect(line).not.toHaveBeenCalled()
  setup.rerender(false)
  await head()
  expect(setup.result.current.cue).toMatchObject({ action: 'tea:pick', message: 'head 台词' })
  await advance(1500)
  expect(setup.result.current.cue).toMatchObject({ action: 'tea:sip', message: 'head 台词' })
  await advance(700)
  expect(setup.result.current.cue?.action).toBe('core:idle')
  expect(line).toHaveBeenCalledOnce()
  await advance(1300)
  expect(setup.result.current.cue).toBeUndefined()
  await head()
  expect(resolve).toHaveBeenCalledTimes(2)
  expect(line).toHaveBeenCalledOnce()
})

it('sends a scripted dialogue to one free member without recursively drawing or voicing a line', async () => {
  const { pet, line, options, loadBook } = fixture()
  const resolve = vi.fn(async () => ({ ...tea, beats: [{ ...tea.beats[0]!, message: '烫，慢慢喝。' }] }))
  const rules = scheduleTea('play', resolve)
  const local = { ...pet, group: { copies: [1], mode: 'free' as const } }
  const setup = renderHook(() => useSingleScene({
    api: options.api, speech: { phase: 'idle', line, stopLine: vi.fn() }, voiceRevision: 1, muted: false, busy: false,
  }, { pet: local, open: true, blocked: false, rules, libraryId: library.id }))
  const bus = new BroadcastChannel('ai-fairy:lines:v1:' + pet.id + '/' + pet.revision)
  const gesture = { type: 'gesture', scene: 'play', member: 1, eventId: 'play-1' }
  await act(async () => { bus.postMessage(gesture) })
  await act(async () => { bus.postMessage({ ...gesture, member: 0 }) })
  expect(resolve).toHaveBeenCalledOnce()
  expect(setup.result.current.cue).toMatchObject({ sourceId: 'tea', message: '烫，慢慢喝。' })
  expect(Channel.sent).toContainEqual(expect.objectContaining({ type: 'show', member: 1, action: 'tea:pick' }))
  expect(loadBook).not.toHaveBeenCalled()
  expect(line).not.toHaveBeenCalled()
  bus.close()
})

it('does not spend sentence cooldown on a cancelled atom and honours the explicit behaviour action first', async () => {
  const { pet, line, options, loadBook } = fixture()
  const single = { ...tea, beats: [tea.beats[0]!] }
  const resolve = vi.fn<() => Promise<SingleSequence>>(async () => single)
  let complete!: (value: SingleSequence) => void
  resolve.mockImplementationOnce(() => new Promise(done => { complete = done }))
  loadBook.mockResolvedValue({ ...library, lines: [phrase('head', { cooldown: 60, action: 'tea/tea:pick' })] })
  const setup = renderHook(({ blocked, explicit }) => useSingleScene({
    api: options.api, speech: { phase: 'idle', line, stopLine: vi.fn() }, voiceRevision: 1, muted: false, busy: false,
    lineAction: resolve,
  }, { pet, open: false, blocked, libraryId: library.id,
    preset: explicit ? { events: { head: { action: 'done' } } } : undefined }),
  { initialProps: { blocked: false, explicit: false } })
  const head = () => act(async () => { setup.result.current.trigger('head') })
  await head()
  expect(resolve).toHaveBeenCalledOnce()
  setup.rerender({ blocked: true, explicit: false })
  await act(async () => complete(single))
  expect(line).not.toHaveBeenCalled()
  setup.rerender({ blocked: false, explicit: false })
  await head()
  expect(setup.result.current.cue).toMatchObject({ action: 'tea:pick', sourceId: 'tea', message: 'head 台词' })
  expect(line).toHaveBeenCalledOnce()
  await head()
  expect(line).toHaveBeenCalledOnce()
  await advance(60_000)
  setup.rerender({ blocked: false, explicit: true })
  await head()
  expect(setup.result.current.cue).toEqual({ action: 'done', message: 'head 台词' })
  expect(resolve).toHaveBeenCalledTimes(2)
  expect(line).toHaveBeenCalledTimes(2)
})

it('weights only the highest eligible tier, skips repeats, and falls through during cooldown', () => {
  const pick = linePicker()
  const a = phrase('head', { id: 'a', cooldown: 3 })
  const b = phrase('head', { id: 'b', weight: 3, cooldown: 1 })
  const c = phrase('head', { id: 'c', priority: 5, weight: 100, cooldown: 2 })
  const lines = [a, b, c, phrase('summon', { priority: 100 })]
  expect(pick(lines, 'play', 0)).toBeUndefined()
  expect(pick(lines, 'head', 0, () => 0.25)).toBe(b)
  expect(pick(lines, 'head', 100, () => 0.8)).toBe(a)
  expect(pick(lines, 'head', 200)).toBe(c)
  expect(pick(lines, 'head', 300)).toBeUndefined()
  expect(pick(lines, 'head', 1000)).toBe(b)
  expect(pick(lines, 'head', 3100, () => 0.95)).toBe(a)
  expect(linePicker()(lines, 'head', 3100, () => 0.24)).toBe(a)
})

it('fires once on a real opening, never on strict remounts, renames, unmuting or a profile refresh', async () => {
  const { setup, options, loadBook, line, pet } = fixture()
  const { rerender, result, unmount } = setup({ ...options, busy: true })
  await advance()
  expect(line).not.toHaveBeenCalled()
  rerender(options)
  await advance()
  expect(line).toHaveBeenCalledOnce()
  expect(loadBook).toHaveBeenCalledExactlyOnceWith(library.id)
  expect(result.current.cues.codex).toEqual({ action: 'happy', message: 'summon 台词' })
  rerender({ ...options, pets: [{ ...pet, name: '新名字', revision: 9 }] })
  rerender({ ...options, muted: true })
  rerender(options)
  await advance()
  expect(line).toHaveBeenCalledOnce()
  expect(result.current.cues.codex).toBeUndefined()
  rerender({ ...options, open: [] })
  rerender(options)
  await advance()
  expect(line).toHaveBeenCalledTimes(2)
  unmount()
  expect(vi.getTimerCount()).toBe(0)
})

it('isolates the same book per slot, supports cabin touches without an open window and keeps explicit silence', async () => {
  const { setup, options, pet, line, loadBook } = fixture()
  const other = { ...options.pets[1]!, packId: 'pack-blue' }
  const studio = { ...options.studio, defaults: { 'pack-blue': library.id } }
  loadBook.mockResolvedValue({ ...library, lines: [phrase('head', { cooldown: 30 })] })
  const { result, rerender } = setup({ ...options, open: [], studio, pets: [pet, other] })
  const head = (id = pet.id) => act(async () => { result.current.trigger(id, 'head') })
  await head()
  await head(other.id)
  expect(line).toHaveBeenCalledTimes(2)
  await head()
  expect(result.current.cues.codex).toBeUndefined()
  expect(result.current.cues.antigravity?.message).toBe('head 台词')
  rerender({ ...options, open: [], pets: [{ ...pet, dialogue: { ...pet.dialogue, libraryId: 'none' } }] })
  await advance(60_000)
  await head()
  expect(line).toHaveBeenCalledTimes(2)
})

it.each(['close', 'outfit', 'book', 'mute', 'busy pet', 'hidden', 'timeout'] as const)(
  'drops late results on %s and does not leak an idle task', async reason => {
    const { setup, options, pet, line, loadBook } = fixture()
    let complete!: (data: Library) => void
    loadBook.mockImplementationOnce(() => new Promise(resolve => { complete = resolve }))
    const { result, rerender, unmount } = setup()
    await advance()
    if (reason === 'close') rerender({ ...options, open: [] })
    if (reason === 'outfit') rerender({ ...options, pets: [{ ...pet, appearance: 'antigravity' }] })
    if (reason === 'book') rerender({ ...options, pets: [{ ...pet, dialogue: { ...pet.dialogue, libraryId: 'lib-other' } }] })
    if (reason === 'mute') rerender({ ...options, muted: true })
    if (reason === 'busy pet') rerender({ ...options, blocked: [pet.id] })
    if (reason === 'hidden') {
      vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
      fireEvent(document, new Event('visibilitychange'))
    }
    if (reason === 'timeout') await advance(3001)
    await act(async () => complete(library))
    expect(result.current.cues.codex).toBeUndefined()
    expect(line).not.toHaveBeenCalled()
    unmount()
    expect(vi.getTimerCount()).toBe(0)
  },
)

it('keeps built-in feedback on missing or damaged content and disables idle explicitly', async () => {
  const { setup, options, pet, line, loadBook } = fixture()
  loadBook.mockRejectedValueOnce('missing').mockResolvedValueOnce(null)
  const { result, rerender } = setup()
  await advance(20_000)
  expect(line).not.toHaveBeenCalled()
  await act(async () => { result.current.trigger('codex', 'head') })
  expect(result.current.cues.codex).toBeUndefined()
  rerender({ ...options, pets: [{ ...pet, dialogue: { ...pet.dialogue, idleSeconds: 0 } }] })
  await advance(60_000)
  expect(line).not.toHaveBeenCalled()
  await act(async () => { result.current.trigger('codex', 'head') })
  expect(result.current.cues.codex?.action).toEqual('talking')
})

it('uses the saved slot and a single system voice for both a cabin card and its live desktop copy', async () => {
  const { options, pet, loadBook } = fixture()
  const speak = vi.fn()
  const cancel = vi.fn()
  vi.stubGlobal('SpeechSynthesisUtterance', class { constructor(readonly text: string) {} })
  vi.stubGlobal('speechSynthesis', { speak, cancel, getVoices: () => [
    { name: '本机', voiceURI: 'local', lang: 'zh', localService: true },
  ] })
  loadBook.mockResolvedValue({ ...library, lines: library.lines.map(line => ({ ...line, voice: 'tts' })) })
  let shown = false
  const watch = async () => () => {}
  const host = {
    list: async () => shown ? [pet.id] : [], watch, drag: vi.fn(),
    show: async () => { shown = !shown }, studio: options.api,
    profiles: { watch, list: async () => ({ ...defaults(), pets: options.pets }),
      update: vi.fn(), recover: vi.fn(), visual: async () => pet },
  }
  const main = render(<Workbench host={host} />)
  await advance()
  const card = within(screen.getByRole('article', { name: '小白' }))
  fireEvent.click(card.getByText('召唤到桌面'))
  await advance()
  expect(card.getByText('summon 台词')).toBeTruthy()
  const desktop = render(<FloatingPet pet={pets[0]} host={host} />)
  await advance()
  expect(within(desktop.container).getByText('summon 台词')).toBeTruthy()
  expect(speak).toHaveBeenCalledOnce()
  openDemo()
  demoAction('摸摸头')
  await advance()
  expect(speak).toHaveBeenCalledOnce()
  expect(within(desktop.container).queryByText('head 台词')).toBeNull()
  fireEvent.click(screen.getByRole('checkbox', { name: '联动桌面' }))
  demoAction('摸摸头')
  await advance()
  expect(within(screen.getByRole('article', { name: '小白' })).getByText('head 台词')).toBeTruthy()
  expect(within(desktop.container).getByText('head 台词')).toBeTruthy()
  expect(speak.mock.calls.map(([utterance]) => utterance.text)).toEqual(['summon 台词', 'head 台词'])
  main.rerender(<Workbench host={host} recording />)
  expect(cancel).toHaveBeenCalledTimes(2)
  expect(screen.queryAllByText('head 台词')).toHaveLength(0)
})

it.each(['free', 'sync'] as Group['mode'][])('links real floating interactions in a %s group to one speaker', async mode => {
  const { setup, options, pet, line } = fixture()
  const group = { mode, copies: [1] }
  // Keep random sibling play out of the mock's no-paint wake deadlines.
  vi.spyOn(Math, 'random').mockReturnValue(.99)
  const host = {
    list: async () => [], show: vi.fn(), watch: vi.fn(), drag: vi.fn(async () => {}),
    profiles: { list: vi.fn(), update: vi.fn(), recover: vi.fn(),
      visual: async () => ({ ...pet, group }), watch: async () => () => {} },
  }
  const { rerender } = setup()
  await advance()
  render(<FloatingPet pet={pets[0]} host={host} />)
  await advance()
  const text = () => screen.getByRole('status').textContent
  const member = () => screen.getByRole('button', { name: '摸摸小白副本 1的头' })
  const menu = () => fireEvent.contextMenu(member())
  expect(text()).toBe('summon 台词')
  expect(line).toHaveBeenCalledOnce()
  fireEvent.click(member())
  await advance()
  expect(text()).toBe('head 台词')
  expect(Array.from(document.querySelectorAll('canvas'), c => c.dataset.action))
    .toEqual([mode === 'free' ? 'idle' : 'talking', 'talking'])
  menu()
  await advance(15_000)
  fireEvent.click(screen.getByText('抛球'))
  await advance()
  expect(text()).toBe('play 台词')
  menu()
  fireEvent.mouseDown(screen.getByTitle('按住名牌拖动'), { button: 0 })
  await advance(400)
  expect(text()).toBe('land 台词')
  menu()
  fireEvent.click(screen.getByText('打个盹'))
  await advance(1500)
  await advance(10500)
  expect(text()).toBe('呼噜呼噜…')
  menu()
  fireEvent.click(screen.getByText('叫醒'))
  // This fixture has no painted canvas receipts. Let each wake phase
  // complete its fallback deadline before starting the idle clock.
  await advance(1300)
  await advance(1500)
  await advance(900)
  await advance(9999)
  expect(text()).toBe('')
  await advance(1)
  expect(text()).toBe('idle 台词')
  expect(line.mock.calls.map(call => call[2].scene)).toEqual(['summon', 'head', 'play', 'land', 'idle'])
  expect(JSON.stringify(Channel.sent)).not.toMatch(/private-token|secret-account|lib-sample/)
  rerender({ ...options, muted: true })
  expect(text()).toBe('')
  fireEvent.click(member())
  await advance()
  expect(text()).toBe('再摸一下！')
})

it('keeps independent per-instance behavior, cooldowns and idle clocks with one shared preset', async () => {
  const { setup, options, pet, line, loadBook } = fixture()
  const preset = { idleSeconds: 20, events: {
    summon: { enabled: false }, head: { action: 'happy', cooldown: 2 }, idle: { action: 'restored' },
  } }
  const base = { ...pet, packId: 'pack-blue' }
  const first = { ...base, id: 'pet-' + '4'.repeat(32),
    behavior: { idleSeconds: 10, events: { head: { action: 'low' } } } }
  const second = { ...base, id: 'pet-' + '5'.repeat(32) }
  const config = { ...options, presets: { 'pack-blue': preset }, pets: [first, second], open: [first.id, second.id] }
  const { result, rerender } = setup(config)
  const head = (id: string) => act(async () => { result.current.trigger(id, 'head') })
  await advance()
  expect(loadBook).not.toHaveBeenCalled()
  await head(first.id)
  await head(first.id)
  await head(second.id)
  expect(line).toHaveBeenCalledTimes(2)
  expect(result.current.cues[first.id]?.action).toBe('low')
  expect(result.current.cues[second.id]?.action).toBe('happy')
  await advance(9999)
  expect(line).toHaveBeenCalledTimes(2)
  await advance(1)
  expect(result.current.cues[first.id]?.action).toBe('restored')
  expect(result.current.cues[second.id]).toBeUndefined()
  await advance(10000)
  expect(line).toHaveBeenCalledTimes(5)
  expect(result.current.cues[second.id]?.action).toBe('restored')
  rerender({ ...config, pets: [{ ...first, behavior: undefined }, second] })
  await head(first.id)
  expect(result.current.cues[first.id]?.action).toBe('happy')
  expect(result.current.cues[second.id]?.action).toBe('restored')
  await advance(10000)
  expect(line).toHaveBeenCalledTimes(6)
})

it('supports silent action-only feedback on a static or built-in appearance with no services', async () => {
  const { setup, options, pet, line, loadBook } = fixture()
  const local = { ...pet, dialogue: { ...pet.dialogue, libraryId: 'none' },
    behavior: { idleSeconds: 10, events: {
      summon: { action: 'happy' }, head: { action: 'tired' }, idle: { action: 'thinking', cooldown: 20 },
    } } }
  const config = { ...options, api: undefined, pets: [local] }
  const { result, rerender, unmount } = setup(config)
  await advance()
  expect(result.current.cues[pet.id]).toEqual({ message: '', action: 'happy' })
  await act(async () => { result.current.trigger(pet.id, 'head') })
  expect(result.current.cues[pet.id]).toEqual({ message: '', action: 'tired' })
  await advance(10000)
  expect(result.current.cues[pet.id]?.action).toBe('thinking')
  await advance(10000)
  expect(result.current.cues[pet.id]).toBeUndefined()
  await advance(10000)
  expect(result.current.cues[pet.id]?.action).toBe('thinking')
  rerender({ ...config, pets: [{ ...local, behavior: { ...local.behavior, idleSeconds: 0 } }] })
  await advance(60000)
  expect(result.current.cues[pet.id]).toBeUndefined()
  expect(loadBook).not.toHaveBeenCalled()
  expect(line).not.toHaveBeenCalled()
  unmount()
  expect(vi.getTimerCount()).toBe(0)
})

it('cancels old timers on pack changes, suspension, deletion and hiding without catching up on resume', async () => {
  const { setup, options, pet, line } = fixture()
  const first = { ...pet, packId: 'pack-a' }
  const second = { ...pet, packId: 'pack-b' }
  const config = { ...options, pets: [first], presets: {
    'pack-a': { idleSeconds: 10, events: { summon: { enabled: false } } },
    'pack-b': { idleSeconds: 20, events: { summon: { enabled: false } } },
  } }
  const { rerender } = setup(config)
  const next = { ...config, pets: [second] }
  await advance(9999)
  rerender(next)
  await advance(19999)
  rerender({ ...next, muted: true })
  await advance(60000)
  rerender(next)
  await advance(19999)
  expect(line).not.toHaveBeenCalled()
  await advance(1)
  expect(line).toHaveBeenCalledOnce()
  rerender({ ...next, open: [] })
  await advance(60000)
  rerender(next)
  await advance(1000)
  rerender({ ...next, pets: [{ ...second, enabled: false }] })
  await advance(60000)
  rerender(next)
  await advance(1000)
  rerender({ ...next, pets: [] })
  await advance(60000)
  expect(line).toHaveBeenCalledOnce()
  expect(Channel.all.size).toBe(0)
})

it('sends a single action and no line or voice to the floating view when all books are disabled', async () => {
  const { setup, options, pet, line, loadBook } = fixture()
  const local = { ...pet, dialogue: { ...pet.dialogue, libraryId: 'none' },
    behavior: { events: { head: { action: 'restored', cooldown: 5 }, play: { enabled: false } } } }
  setup({ ...options, pets: [local] })
  const host = {
    list: async () => [], show: vi.fn(), watch: vi.fn(), drag: vi.fn(async () => {}),
    profiles: { list: vi.fn(), update: vi.fn(), recover: vi.fn(),
      visual: async () => local, watch: async () => () => {} },
  }
  render(<FloatingPet pet={pets[0]} host={host} />)
  await advance()
  const member = screen.getByRole('button', { name: '摸摸小白的头' })
  fireEvent.click(member)
  fireEvent.click(member)
  await advance()
  expect(document.querySelector('canvas')?.dataset.action).toBe('restored')
  expect(screen.getByRole('status').textContent).toBe('')
  fireEvent.contextMenu(member)
  await advance()
  fireEvent.click(screen.getByText('抛球'))
  await advance()
  expect(screen.getByRole('status').textContent).toBe('看我接球！')
  expect(Channel.sent.filter(data => (data as { type?: string }).type === 'show')).toHaveLength(1)
  expect(loadBook).not.toHaveBeenCalled()
  expect(line).not.toHaveBeenCalled()
})

it('runs every scene with the same choices in the house and in a single-window host', async () => {
  const { pet, options } = fixture()
  const env = {
    ...pageEnvironment, random: () => 0.9,
    channel: () => undefined, visible: () => true,
  }
  const line = vi.fn()
  const spoken = vi.fn()
  const wrapper = ({ children }: { children: React.ReactNode }) =>
    <RuntimeEnvironment.Provider value={env}>{children}</RuntimeEnvironment.Provider>
  const house = renderHook(() => {
    const speech = useSpeech(true, options.tts, [pet])
    return useLines({ ...options, pets: [pet], speech: { ...speech, line } })
  }, { wrapper })
  const target = { pet, open: true, blocked: false, libraryId: library.id }
  const single = renderHook(() => useSingleScene({
    speech: { phase: 'idle', line: spoken, stopLine: vi.fn() },
    voiceRevision: options.tts.revision, api: options.api, muted: false, busy: false,
  }, target), { wrapper })
  await advance()
  for (const scene of ['summon', 'head', 'play', 'land', 'idle'] as const) {
    if (scene === 'idle') await advance(10_000)
    else if (scene !== 'summon') {
      await act(async () => {
        house.result.current.trigger(pet.id, scene)
        single.result.current.trigger(scene)
      })
    }
    expect(single.result.current.cue?.message).toBe(scene + ' 台词')
    expect(single.result.current.cue).toEqual(house.result.current.cues[pet.id])
  }
  expect(spoken).toHaveBeenCalledTimes(5)
  expect(spoken.mock.calls.map(c => c[2])).toEqual(line.mock.calls.map(c => c[2]))
  house.unmount()
  single.unmount()
  expect(vi.getTimerCount()).toBe(0)
})

it('uses the floating owner visibility, deduplicates delivery and releases the local bridge', async () => {
  const { pet, options, line } = fixture()
  let visible = true
  const listeners = new Set<() => void>()
  const env = {
    ...pageEnvironment, visible: () => visible,
    watch(change: () => void) { listeners.add(change); return () => { listeners.delete(change) } },
    channel: () => new BroadcastChannel('standalone-test'),
  }
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
  const stopLine = vi.fn()
  const api = { loadBook: options.api!.loadBook, readAudio: options.api!.readAudio }
  const window = new BroadcastChannel('standalone-test')
  const setup = renderHook(() => useSingleScene({
    reminders: true, speech: { phase: 'idle', line, stopLine }, voiceRevision: 1, muted: false, busy: false, api,
  }, { pet, open: true, blocked: false, libraryId: library.id }), {
    wrapper: ({ children }) => <RuntimeEnvironment.Provider value={env}>{children}</RuntimeEnvironment.Provider>,
  })
  await advance()
  expect(line).toHaveBeenCalledOnce()
  const head = { type: 'gesture', scene: 'head', member: 0, eventId: 'event-1' }
  await act(async () => window.postMessage(head))
  await act(async () => window.postMessage(head))
  await act(async () => window.postMessage({ ...head, member: 1 }))
  await act(async () => window.postMessage({ ...head, eventId: 'expired', at: env.now() - 4000, expires: env.now() - 1000 }))
  await act(async () => window.postMessage({ ...head, eventId: 'future', at: env.now() + 10 }))
  expect(line).toHaveBeenCalledTimes(2)
  visible = false
  act(() => listeners.forEach(fn => fn()))
  expect(setup.result.current.cue).toBeUndefined()
  expect(stopLine).toHaveBeenCalledWith(pet.id)
  const claim = vi.fn(() => true)
  expect(setup.result.current.celebrate({ cast: [{ id: pet.id }], action: 'happy', message: '喝水', ornament: 'none' }, claim)).toBe(false)
  expect(claim).not.toHaveBeenCalled()
  await advance(60_000)
  visible = true
  act(() => listeners.forEach(fn => fn()))
  await advance(9999)
  expect(line).toHaveBeenCalledTimes(2)
  await advance(1)
  expect(line).toHaveBeenCalledTimes(3)
  setup.unmount()
  window.close()
  expect(listeners.size).toBe(0)
  expect(vi.getTimerCount()).toBe(0)
})

it('deduplicates phase updates across copies and lets a collision retire a late throw before audio', async () => {
  const { pet, line, loadBook } = fixture()
  let release!: (book: Library) => void
  loadBook.mockReturnValueOnce(new Promise(resolve => { release = resolve }))
  const api = { loadBook, readAudio: vi.fn() }
  const stopLine = vi.fn()
  const bus = pageEnvironment.channel(pet.id, pet.revision)!
  const target = { pet, open: true, blocked: false, libraryId: library.id }
  const view = renderHook(() => useSingleScene({
    api, speech: { phase: 'idle', line, stopLine }, muted: false, busy: false, voiceRevision: 0,
  }, target))
  await advance()
  const detail = (stage: string, eventId: string, member = 0) => ({
    type: 'interaction', stage, eventId, member, at: Date.now(), expires: Date.now() + 1200, round: 3,
  })
  await act(async () => {
    bus.postMessage({ type: 'state', blocked: true, hardBlocked: false })
    bus.postMessage(detail('release', 'throw'))
    bus.postMessage(detail('collision', 'hit'))
    bus.postMessage(detail('collision', 'copy', 1))
    release({ ...library, lines: [
      phrase('play', { stage: 'release', voice: 'audio', text: '起飞！' }),
      phrase('land', { stage: 'collision', voice: 'audio', text: '撞到了！', action: 'touched' }),
      phrase('idle', { stage: 'sleep-call', text: '醒啦。' }),
    ] })
  })
  expect(line).toHaveBeenCalledTimes(1)
  expect(view.result.current.cue).toMatchObject({ message: '撞到了！', action: 'idle' })
  expect(Channel.sent).toContainEqual(expect.objectContaining({ type: 'show', member: 0, textOnly: true, interactionId: 'hit' }))
  await act(async () => {
    bus.postMessage(detail('collision', 'again'))
    bus.postMessage({ ...detail('sleep-call', 'old'), expires: Date.now() })
    bus.postMessage({ ...detail('sleep-call', 'invalid'), hotspot: 'bad key' })
    bus.postMessage({ type: 'state', blocked: true, hardBlocked: true })
    bus.postMessage(detail('sleep-call', 'paused'))
  })
  expect(line).toHaveBeenCalledTimes(1)
  expect(view.result.current.cue).toBeUndefined()
  await act(async () => {
    bus.postMessage({ type: 'state', blocked: true, hardBlocked: false })
    bus.postMessage(detail('sleep-call', 'wake'))
  })
  expect(view.result.current.cue?.message).toBe('醒啦。')
  await act(async () => bus.postMessage({ type: 'retire', eventId: 'wake' }))
  expect(view.result.current.cue).toBeUndefined()
  bus.close()
})

it('routes the same visible hotspot to independent libraries and ignores a stale revision', async () => {
  const { pet, options, setup, loadBook, line } = fixture()
  const other = { ...pet, id: 'pet-two', dialogue: { ...pet.dialogue, libraryId: 'other' } }
  loadBook.mockImplementation(async id => ({ id, name: id, lines: [phrase('head', { hotspot: 'ear', text: id })] }))
  const view = setup({ ...options, pets: [pet, other], open: [pet.id, other.id] })
  const a = pageEnvironment.channel(pet.id, pet.revision)!
  const b = pageEnvironment.channel(other.id, other.revision)!
  const touched = { type: 'gesture', scene: 'head', stage: 'head', hotspot: 'ear', member: 0, eventId: 'tap' }
  await advance()
  await act(async () => {
    a.postMessage(touched)
    b.postMessage(touched)
  })
  expect(view.result.current.cues[pet.id]).toMatchObject({ message: library.id, action: 'idle' })
  expect(Channel.sent).toContainEqual(expect.objectContaining({ type: 'show', message: library.id, textOnly: true }))
  expect(view.result.current.cues[other.id]?.message).toBe('other')
  view.rerender({ ...options, pets: [{ ...pet, revision: 9 }], open: [pet.id] })
  await act(async () => a.postMessage({ ...touched, eventId: 'old' }))
  expect(line).toHaveBeenCalledTimes(2)
  expect(view.result.current.cues[pet.id]).toBeUndefined()
  a.close()
  b.close()
})

it('keeps the first caption with its voice when a second poke is merged during a slow read', async () => {
  const { pet, setup, line, loadBook } = fixture()
  let release!: (book: Library) => void
  loadBook.mockReturnValueOnce(new Promise(resolve => { release = resolve }))
  const house = setup()
  const surface = renderHook(() => useWindowLines(pet, true, false))
  await advance()
  const poke = () => act(() => surface.result.current.gesture('body', 0, false, 'sleeve'))
  poke()
  await advance(100)
  poke()
  const text = '袖口沾了颗星。'
  await act(async () => release({ ...library, lines: [
    phrase('play', { stage: 'body', hotspot: 'sleeve', voice: 'audio', text }),
  ] }))
  expect(line).toHaveBeenCalledTimes(1)
  expect(house.result.current.cues[pet.id]?.message).toBe(text)
  expect(surface.result.current.cue?.message).toBe(text)
  await advance(550)
  poke()
  await advance()
  expect(line).toHaveBeenCalledTimes(2)
  expect(surface.result.current.cue?.message).toBe(text)
})

it.each(['head', 'body'] as const)('merges rapid %s taps only on the same hotspot of the same free member', async kind => {
  const { options, pet, setup, line, loadBook } = fixture()
  const visual = { ...pet, group: { mode: 'free' as const, copies: [1] } }
  loadBook.mockResolvedValue({ ...library, lines: [
    phrase(kind === 'head' ? 'head' : 'play', { stage: kind, hotspot: 'star', voice: 'audio' }),
  ] })
  setup({ ...options, pets: [visual] })
  const surface = renderHook(() => useWindowLines(visual, true, false))
  await advance()
  const tap = async (member: number) => {
    await act(async () => surface.result.current.gesture(kind, member, false, 'star'))
    await advance(100)
    expect(surface.result.current.cue?.member).toBe(member)
  }
  await tap(0)
  await tap(0)
  expect(line).toHaveBeenCalledTimes(1)
  await tap(1)
  await tap(1)
  expect(line).toHaveBeenCalledTimes(2)
  await tap(0)
  expect(line).toHaveBeenCalledTimes(3)
})

it.each(['head', 'land'] as const)('retires a slow %s read even if the busy interval ends before it resolves', async scene => {
  const { pet, options, setup, line, loadBook } = fixture()
  let release!: (book: Library) => void
  loadBook.mockReturnValueOnce(new Promise(resolve => { release = resolve }))
  const view = setup()
  const surface = renderHook(() => useWindowLines(pet, true, false))
  await advance()
  const touch = () => act(() => surface.result.current.gesture(scene, 0, scene === 'land'))
  touch()
  view.rerender({ ...options, busy: true })
  await advance(60)
  view.rerender(options)
  await act(async () => release({ ...library, lines: [phrase(scene, { stage: scene, voice: 'audio', cooldown: 10 })] }))
  expect(line).not.toHaveBeenCalled()
  expect(surface.result.current.cue).toBeUndefined()
  touch()
  await advance()
  expect(line).toHaveBeenCalledTimes(1)
  expect(surface.result.current.cue?.message).toBe(scene + ' 台词')
})
