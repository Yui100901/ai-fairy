// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { defaults } from '../profiles/model'
import { CalendarPanel } from './Calendar'
import { breakDefaults, fresh, type Diary, type Plan } from './clock'
import { standard, type Settings } from '../social/model'
import { reminderTargets, useDiary, useReminders } from './runtime'
import type { Offer } from './client'
import { listenCalendar } from './receipt'

const invoke = vi.hoisted(() => vi.fn())
const listeners = new Map<string, (event: { payload: unknown }) => void>()
vi.mock('@tauri-apps/api/core', () => ({
  isTauri: () => true, invoke,
  Channel: class { constructor(public send: (offer: Offer) => void) {} },
}))
vi.mock('@tauri-apps/api/event', () => ({
  listen: async (event: string, callback: (event: { payload: unknown }) => void) => {
    listeners.set(event, callback)
    return () => listeners.delete(event)
  },
}))
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => ({ label: 'test' }) }))

const key = 'ai-fairy:calendar:v1:house'
const pets = defaults().pets.slice(0, 2).map(p => ({ ...p, name: '小白' }))
const plan = (id: string): Plan => ({ ...fresh(pets[1]!.id, 1710000000000), id, message: '开花了',
  kind: 'delay', minutes: 1, ornament: 'flower' })
const calls = (name: string) => invoke.mock.calls.filter(([cmd]) => cmd === name)
let snapshot: Diary
const offer: Offer = { id: 'one', ticket: 21, revision: 7, actors: [pets[1]!.revision] }
beforeEach(() => {
  vi.stubGlobal('__TAURI_INTERNALS__', {})
  snapshot = { revision: 7, plans: [plan('one')] }
  invoke.mockReset().mockImplementation(async (name: string) => {
    if (name === 'calendar_open') return { book: snapshot, imported: true }
    if (name === 'calendar_watch') return 1
    if (name === 'calendar_claim') return true
  })
})
afterEach(() => {
  cleanup()
  listeners.clear()
  localStorage.clear()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it('imports legacy data once after durable success and never writes delivery state to browser storage', async () => {
  const raw = JSON.stringify({ plans: [plan('one')] })
  localStorage.setItem(key, raw)
  const view = renderHook(() => useDiary())
  await waitFor(() => expect(view.result.current.active).toBe(true))
  expect(invoke).toHaveBeenCalledWith('calendar_open', { legacy: raw })
  expect(localStorage.getItem(key)).toBeNull()
  snapshot = { ...snapshot, revision: 8 }
  invoke.mockResolvedValueOnce(snapshot)
  await act(async () => { await view.result.current.save('one', { ...plan('one'), delivered: true }) })
  const [, data] = calls('calendar_edit')[0]!
  expect(data.revision).toBe(7)
  expect(data.change.entry).not.toHaveProperty('delivered')
  expect(data.change.entry).not.toHaveProperty('since')
  expect(localStorage.getItem(key)).toBeNull()
  expect(view.result.current.book?.revision).toBe(8)
  act(() => listeners.get('calendar-changed')?.({ payload: 7 }))
  expect(calls('calendar_open')).toHaveLength(1)
})

it('does not erase a legacy copy when the native file already existed', async () => {
  localStorage.setItem(key, 'existing copy')
  invoke.mockResolvedValueOnce({ book: snapshot, imported: false })
  const view = renderHook(() => useDiary())
  await waitFor(() => expect(view.result.current.active).toBe(true))
  expect(localStorage.getItem(key)).toBe('existing copy')
})

it('retains legacy data after an import failure and starts no clock or retry loop', async () => {
  localStorage.setItem(key, 'broken')
  invoke.mockRejectedValueOnce('storage')
  const view = renderHook(() => useDiary())
  await waitFor(() => expect(view.result.current.failed).toBe(true))
  expect(localStorage.getItem(key)).toBe('broken')
  expect(view.result.current.active).toBe(false)
})

it('revokes the entire visual cast when either the card or a participant is paused', async () => {
  const pair: Plan = { ...plan('bond'), kind: 'bond', partner: pets[0]!.id, event: 'paper' }
  snapshot.plans = [pair]
  const view = renderHook(() => useDiary())
  await waitFor(() => expect(view.result.current.active).toBe(true))
  const diary = view.result.current
  const settings = { config: { memory: true, pauseUntil: 0, pets: {} }, storage: true,
    pairs: [{ a: pair.partner, b: pair.target, paused: false, cards: [{ event: pair.event, day: 20240102 }] }] } as Settings
  expect([...reminderTargets(diary, settings).values()]).toEqual([[pair.target, pair.partner]])
  settings.pairs[0]!.paused = true
  expect(reminderTargets(diary, settings).size).toBe(0)
  settings.pairs[0]!.paused = false
  settings.config.pets[pair.partner] = { ...standard, paused: true }
  expect(reminderTargets(diary, settings).size).toBe(0)
})

it('only presents after a native offer and a successful claim, skipping busy and stale targets', async () => {
  const play = vi.fn(async (_: unknown, claim: () => Promise<boolean>) => await claim())
  const view = renderHook((busy: boolean) => {
    const diary = useDiary()
    useReminders({ diary, busy, pets, celebrate: play })
  }, { initialProps: true })
  await waitFor(() => expect(calls('calendar_watch')).toHaveLength(1))
  const push = async (item: Offer) => act(async () => calls('calendar_watch')[0]![1].events.send(item))
  await push(offer)
  view.rerender(false)
  await push({ ...offer, revision: 5 })
  await push({ ...offer, actors: [-1] })
  expect(play).not.toHaveBeenCalled()
  expect(calls('calendar_claim').every(([, value]) => !value.accepted)).toBe(true)
  await push(offer)
  expect(play.mock.calls[0]![0]).toMatchObject({ cast: [{ id: pets[1]!.id }], ornament: 'flower' })
  expect(calls('calendar_claim').at(-1)?.[1]).toEqual({ ticket: 21, accepted: true })
  fireEvent(window, new Event('focus'))
  fireEvent(document, new Event('visibilitychange'))
  expect(play).toHaveBeenCalledOnce()
  view.unmount()
  expect(invoke).toHaveBeenCalledWith('calendar_unwatch', { watchId: 1 })
  await push(offer)
  expect(play).toHaveBeenCalledOnce()
})

it('declines a program if the actor becomes unavailable during preflight', async () => {
  snapshot.plans = [{ ...plan('one'), program: true, action: 'host/story:pause' }]
  let available = true
  const story = vi.fn(async (_key: string, _ids: string[], claim: () => Promise<boolean>) => {
    available = false
    return claim()
  })
  renderHook(() => useReminders({ diary: useDiary(), busy: false, pets, story,
    eligible: () => available, celebrate: vi.fn() }))
  await waitFor(() => expect(calls('calendar_watch')).toHaveLength(1))
  await act(async () => calls('calendar_watch')[0]![1].events.send(offer))
  expect(story).toHaveBeenCalledOnce()
  expect(calls('calendar_claim')[0]![1]).toEqual({ ticket: offer.ticket, accepted: false })
})

it('only votes for the displayed revision and reports no private text or trusted identity', async () => {
  const stop = listenCalendar(7, () => true)
  const push = listeners.get('calendar-offer')!
  push({ payload: { ticket: 8, revision: 7 } })
  push({ payload: { ticket: 9, revision: 2 } })
  stop?.()
  push({ payload: { ticket: 10, revision: 7 } })
  expect(calls('calendar_vote')).toEqual([
    ['calendar_vote', { ticket: 8, accepted: true }],
    ['calendar_vote', { ticket: 9, accepted: false }],
  ])
})

it('keeps a browser-only draft local, clearly disabling saves and never reading a house diary', async () => {
  vi.unstubAllGlobals()
  localStorage.setItem(key, JSON.stringify(snapshot))
  function Panel() {
    const diary = useDiary('solo-A', pets[0]!.id)
    return <CalendarPanel diary={diary} pets={[pets[0]!]} />
  }
  render(<Panel />)
  fireEvent.click(screen.getByText(/精灵日历/))
  expect(screen.getByText(/浏览器仅可编辑草稿/)).toBeTruthy()
  expect(screen.queryByText(/开花了/)).toBeNull()
  fireEvent.click(screen.getByText('新建安排'))
  fireEvent.change(screen.getByLabelText('周期'), { target: { value: 'birthday' } })
  expect((screen.getByLabelText(/日期/) as HTMLInputElement).value).toBe('')
  fireEvent.change(screen.getByLabelText('周期'), { target: { value: 'delay' } })
  fireEvent.change(screen.getByLabelText('台词'), { target: { value: '晚安' } })
  await act(async () => { fireEvent.click(screen.getByText('预演安排')) })
  expect((screen.getByText('保存安排') as HTMLButtonElement).disabled).toBe(true)
  expect(invoke).not.toHaveBeenCalled()
  expect(localStorage.getItem(key)).toEqual(JSON.stringify(snapshot))
})

it('uses the same calendar editor for an individual rest plan, without saving or claiming previews', async () => {
  const save = vi.fn(async () => true)
  const submit = vi.fn()
  const target = pets[1]!.id
  render(<form onSubmit={e => { e.preventDefault(); submit() }}><CalendarPanel
    diary={{ book: snapshot, active: true, native: true, failed: false, fail: vi.fn(),
      solo: undefined, dismiss: vi.fn(), save }}
    pets={pets} filter={{ pet: target, source: 'rest' }} /></form>)
  expect(screen.queryByText(/开花了/)).toBeNull()
  fireEvent.click(screen.getByText('新建周期休息'))
  expect(screen.getByLabelText<HTMLSelectElement>('精灵').value).toBe(target)
  fireEvent.change(screen.getByLabelText('台词'), { target: { value: '喝杯水' } })
  fireEvent.change(screen.getByLabelText('结束时间'), { target: { value: '09:45' } })
  expect(screen.getByText<HTMLButtonElement>('保存安排').disabled).toBe(true)
  fireEvent.change(screen.getByLabelText('结束时间'), { target: { value: '18:00' } })
  fireEvent.click(screen.getByLabelText('周六'))
  fireEvent.click(screen.getByLabelText('本机语音提示'))
  await act(async () => { fireEvent.click(screen.getByText('预演安排')) })
  expect(await screen.findByText('喝杯水')).toBeTruthy()
  expect(save).not.toHaveBeenCalled()
  expect(calls('calendar_claim')).toHaveLength(0)
  await act(async () => { fireEvent.click(screen.getByText('保存安排')) })
  expect(submit).not.toHaveBeenCalled()
  expect(save).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
    target, kind: 'rest', minutes: 45, rest: { days: [1, 2, 3, 4, 5, 6], start: '09:00', end: '18:00', bubble: true, voice: true },
  }))
})

it('presents the bubble and optional fixed local voice only on a committed rest offer', async () => {
  const defaults = breakDefaults()
  snapshot.plans = [{ ...plan('one'), ...defaults, rest: { ...defaults.rest!, voice: true } }]
  const play = vi.fn(async (_: unknown, claim: () => Promise<boolean>) => claim())
  const stop = vi.fn()
  const remind = vi.fn(() => stop)
  const view = renderHook(() => useReminders({ diary: useDiary(), busy: false, pets, celebrate: play, remind }))
  await waitFor(() => expect(calls('calendar_watch')).toHaveLength(1))
  const push = () => act(async () => calls('calendar_watch')[0]![1].events.send({ ...offer, voiceUntil: 999 }))
  invoke.mockResolvedValueOnce(false)
  await push()
  expect(remind).not.toHaveBeenCalled()
  await push()
  expect(play.mock.calls[1]?.[0]).toMatchObject({ action: 'idle', ornament: 'none', message: '开花了' })
  expect(remind).toHaveBeenCalledExactlyOnceWith(pets[1], '休息一下吧。', 999)
  view.unmount()
  expect(stop).toHaveBeenCalledOnce()
})
