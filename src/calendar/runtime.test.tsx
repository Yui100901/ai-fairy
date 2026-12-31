// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { defaults } from '../profiles/model'
import { CalendarPanel } from './Calendar'
import { decode, fresh, type Plan } from './clock'
import { standard, type Settings } from '../social/model'
import { reminderTargets, useDiary, useReminders } from './runtime'

const key = 'ai-fairy:calendar:v1:house'
const pets = defaults().pets.slice(0, 2).map(p => ({ ...p, name: '小白' }))
const plan = (id: string): Plan => ({ ...fresh(pets[1]!.id, Date.now() - 60000), id, message: '开花了',
  kind: 'delay', minutes: 1, ornament: 'flower' })
beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-12-31T11:50:00'))
})
afterEach(() => { cleanup(); localStorage.clear(); vi.useRealTimers() })

it('revokes the entire anniversary cast when either the card or a participant is paused', () => {
  const pair = { ...plan('bond'), kind: 'bond', partner: pets[0]!.id, event: 'paper' }
  localStorage.setItem(key, JSON.stringify({ plans: [pair] }))
  const diary = renderHook(() => useDiary()).result.current
  const settings = { config: { memory: true, pauseUntil: 0, pets: {} }, storage: true,
    pairs: [{ a: pair.partner, b: pair.target, paused: false, cards: [{ event: pair.event, day: 20240102 }] }] } as Settings
  expect([...reminderTargets(diary, settings).values()]).toEqual([[pair.target, pair.partner]])
  settings.pairs[0]!.paused = true
  expect(reminderTargets(diary, settings).size).toBe(0)
  settings.pairs[0]!.paused = false
  settings.config.pets[pair.partner] = { ...standard, paused: true }
  expect(reminderTargets(diary, settings).size).toBe(0)
})

it('waits for idle, debounces wake-ups, claims one identity and never plays a stale restart', async () => {
  localStorage.setItem(key, JSON.stringify({ plans: [plan('one'), plan('two')] }))
  const play = vi.fn((_: unknown, claim: () => boolean) => claim())
  function useScene(busy: boolean) {
    const diary = useDiary()
    useReminders({ diary, busy, pets, celebrate: play })
    return diary
  }
  const view = renderHook(useScene, { initialProps: true })
  await act(() => vi.advanceTimersByTimeAsync(10000))
  expect(play).not.toHaveBeenCalled()
  view.rerender(false)
  await act(() => vi.advanceTimersByTimeAsync(5000))
  expect(play.mock.calls[0]![0]).toMatchObject({ cast: [{ id: pets[1]!.id }], ornament: 'flower' })
  await act(async () => {
    window.dispatchEvent(new Event('focus'))
    window.dispatchEvent(new Event('focus'))
    await vi.advanceTimersByTimeAsync(9000)
  })
  expect(play).toHaveBeenCalledTimes(1)
  view.unmount()
  vi.setSystemTime(Date.now() + 3600000)
  const again = renderHook(useScene, { initialProps: false })
  await act(() => vi.advanceTimersByTimeAsync(5000))
  expect(again.result.current.book?.missed?.id).toBe('two')
  expect(play).toHaveBeenCalledTimes(1)
})
it('acknowledges only the latest eligible reminder after multiple expirations during one absence', async () => {
  const before = Date.now()
  const plans = ['private', 'old', 'latest'].map((id, i) => ({
    ...plan(id), since: before - 180000 + i * 1000, window: 1, digest: id !== 'private',
  }))
  const future = { ...plan('next'), since: before, minutes: 2 }
  localStorage.setItem(key, JSON.stringify({ plans: [...plans, future] }))
  const celebrate = vi.fn((_: unknown, claim: () => boolean) => claim())
  function useScene() {
    const diary = useDiary()
    useReminders({ diary, busy: false, pets, celebrate })
    return diary
  }
  const first = renderHook(useScene)
  await act(() => vi.advanceTimersByTimeAsync(10))
  const diary = first.result.current
  expect(diary.book?.missed?.id).toBe('latest')
  act(() => { expect(diary.save({ ...diary.book!, missed: undefined })).toBe(true) })
  await act(() => vi.advanceTimersByTimeAsync(15000))
  expect(first.result.current.book?.missed).toBeUndefined()
  expect(celebrate).not.toHaveBeenCalled()
  first.unmount()
  const reopened = renderHook(useScene)
  // Flush each five-second tick separately so React commits a successful claim.
  for (let tick = 0; tick < 24; tick++) await act(() => vi.advanceTimersByTimeAsync(5000))
  expect(reopened.result.current.book?.missed).toBeUndefined()
  expect(celebrate).toHaveBeenCalledTimes(1)
})

it('does not consume a program if the actor becomes unavailable during preflight', async () => {
  localStorage.setItem(key, JSON.stringify({ plans: [{ ...plan('one'), program: true, action: 'host/story:pause' }] }))
  let available = true
  const story = vi.fn(async (_key: string, _ids: string[], claim: () => boolean) => {
    available = false
    return claim()
  })
  const view = renderHook(() => useReminders({ diary: useDiary(), busy: false, pets,
    story, eligible: () => available, celebrate: vi.fn() }))
  await act(() => vi.advanceTimersByTimeAsync(5000))
  expect(story).toHaveBeenCalledTimes(1)
  expect(decode(localStorage.getItem(key)).plans[0]!.through).toBeUndefined()
  view.unmount()
})
it('preview remains local and recipient storage never loads a house entry', async () => {
  localStorage.setItem(key, JSON.stringify({ plans: [plan('home')] }))
  function Panel() {
    const diary = useDiary('solo-A', pets[0]!.id)
    return <CalendarPanel diary={diary} pets={[pets[0]!]} />
  }
  render(<Panel />)
  expect(screen.queryByText(/开花了/)).toBeNull()
  fireEvent.click(screen.getByText(/精灵日历/))
  fireEvent.click(screen.getByText('新建安排'))
  fireEvent.change(screen.getByLabelText('周期'), { target: { value: 'birthday' } })
  expect((screen.getByLabelText(/日期/) as HTMLInputElement).value).toBe('')
  fireEvent.change(screen.getByLabelText('周期'), { target: { value: 'delay' } })
  fireEvent.change(screen.getByLabelText('台词'), { target: { value: '晚安' } })
  await act(async () => { fireEvent.click(screen.getByText('预演安排')) })
  const solo = 'ai-fairy:calendar:v1:solo-A'
  expect(localStorage.getItem(solo)).toBeNull()
  fireEvent.click(screen.getByText('保存安排'))
  expect(decode(localStorage.getItem(solo)).plans[0]?.target).toBe(pets[0]!.id)
  fireEvent.click(screen.getByText('停用'))
  expect(decode(localStorage.getItem(solo)).plans[0]?.enabled).toBe(false)
  fireEvent.click(screen.getByText('删除'))
  expect(decode(localStorage.getItem(solo)).plans).toEqual([])
  expect(decode(localStorage.getItem(key)).plans[0]?.id).toBe('home')
})
