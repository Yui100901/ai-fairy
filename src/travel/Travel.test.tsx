// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { defaults } from '../profiles/model'
import type { Settings } from '../social/model'
import { useTravel } from './Travel'
import { updateJournal, type Duo } from './journal'

const { event } = vi.hoisted(() => ({ event: vi.fn() }))
vi.mock('@tauri-apps/api/event', () => ({ listen: event }))

const roster = defaults().pets
const duo: Duo = [roster[0]!.id, roster[1]!.id]
const settings: Settings = {
  config: { mode: 'daily', pauseUntil: 0, experimental: false, reduced: false, memory: true,
    pets: {}, abilities: {}, exclusions: [], revision: 3 },
  storage: true,
  pairs: [{ a: duo[1], b: duo[0], score: 2, paused: false, recent: ['paper'],
    cards: [{ event: 'paper', day: 20261229, reversed: true }] }],
}

function Room(overrides: Partial<Parameters<typeof useTravel>[0]>) {
  const trip = useTravel({ enabled: true, desktop: true, open: duo, busy: false, settings,
    roster, blocked: [], ...overrides })
  return <>
    <output>{trip.cue(duo[0])?.message}</output>
    <output>{trip.cue(duo[1])?.message}</output>
    {trip.panel}
  </>
}

const click = (name: string) => fireEvent.click(screen.getByText(name))
const expand = () => {
  const panel = document.querySelector('details')!
  panel.open = true
  fireEvent(panel, new Event('toggle'))
}
const read = () => updateJournal(localStorage, roster, { type: 'refresh' }).book
const receive = (interaction: number, ids = [...duo].reverse()) => act(() =>
  event.mock.calls.at(-1)![1]({ payload: { ids, interaction, segment: 0 } }))
function writeTrip() {
  const { book } = updateJournal(localStorage, roster, { type: 'start', duo, lunch: 1, minutes: 1 })
  updateJournal(localStorage, roster, { type: 'return', id: book.active!.id })
}
beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  event.mockResolvedValue(() => {})
})
afterEach(() => {
  cleanup()
  localStorage.clear()
  sessionStorage.clear()
  vi.useRealTimers()
  vi.restoreAllMocks()
  event.mockReset()
})

it('books two originals, restores a trip, completes offline and runs a single two-role visit', async () => {
  const first = render(<Room />)
  expand()
  fireEvent.change(screen.getByLabelText('便当'), { target: { value: '2' } })
  fireEvent.change(screen.getByLabelText('时长'), { target: { value: '1' } })
  click('带上便当出发')
  expect(read().active?.lunch).toBe(2)
  first.unmount()
  render(<Room />)
  expand()
  expect(screen.getByText('提前返回')).toBeTruthy()
  act(() => { vi.advanceTimersByTime(60_000) })
  expect(screen.getByText('共同解锁 1 张伙伴纪念卡')).toBeTruthy()
  expect(read().cards[0]?.visited).toBe(false)
  click('主动回访送礼')
  expect(read().cards[0]?.visited).toBe(true)
  expect(screen.getAllByRole('status')[0]?.textContent).toContain('还记得')
  act(() => { vi.advanceTimersByTime(1700) })
  expect(screen.getAllByRole('status')[1]?.textContent).toBeTruthy()
  expect(screen.queryByText('主动回访送礼')).toBeNull()
  click('清空旅行记录')
  expect(read().cards).toHaveLength(1)
  click('确认清空旅行记录')
  expect(localStorage.length).toBe(0)
  expect(screen.getAllByRole('status')[1]?.textContent).toBe('')
})

it('ignores paused, absent, busy, unrelated and stale encounters, including duplicates across cards', async () => {
  writeTrip()
  writeTrip()
  const ui = render(<Room />)
  await act(async () => {})
  expect(event).toHaveBeenCalledWith('trip-encounter', expect.any(Function))
  ui.rerender(<Room roomHidden />)
  receive(0)
  expect(read().cards.every(c => !c.visited)).toBe(true)
  ui.rerender(<Room />)
  receive(1, [duo[0], 'dsh'])
  ui.rerender(<Room busy />)
  receive(2)
  ui.rerender(<Room open={[duo[1]]} />)
  receive(3)
  ui.rerender(<Room blocked={[duo[0]]} />)
  receive(4)
  ui.rerender(<Room settings={{ ...settings, pairs: [{ ...settings.pairs[0]!, paused: true }] }} />)
  receive(5)
  ui.rerender(<Room settings={{ ...settings, config: { ...settings.config, mode: 'off' } }} />)
  receive(6)
  ui.rerender(<Room />)
  receive(6)
  expect(read().cards.every(c => !c.visited)).toBe(true)
  receive(7)
  expect(read().cards.filter(c => c.visited)).toHaveLength(1)
  ui.rerender(<Room busy />)
  expect(screen.getAllByRole('status')[0]?.textContent).toBe('')
  ui.rerender(<Room />)
  receive(7)
  expect(read().cards.filter(c => c.visited)).toHaveLength(1)
  receive(8)
  expect(read().cards.every(c => c.visited)).toBe(true)
})

it('does not lose a trip on a loading roster and prunes a removed traveler after edits commit', () => {
  writeTrip()
  const ui = render(<Room enabled={false} roster={[]} />)
  expect(read().cards).toHaveLength(1)
  ui.rerender(<Room />)
  expand()
  click('带上便当出发')
  expect(read().active).toBeTruthy()
  ui.rerender(<Room roster={roster.slice(0, 1)} />)
  expect(localStorage.length).toBe(0)
  expect(screen.queryByText('提前返回')).toBeNull()
})

it('does not spend a pending visit while a separate stage covers the room', async () => {
  writeTrip()
  render(<Room />)
  await act(async () => {})
  const stage = document.createElement('dialog')
  stage.open = true
  document.body.append(stage)
  try {
    receive(1)
    expect(read().cards[0]?.visited).toBe(false)
  } finally { stage.remove() }
  receive(2)
  expect(read().cards[0]?.visited).toBe(true)
})
