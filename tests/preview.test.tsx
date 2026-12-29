// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { demoAction, openDemo, toggleDemoPet } from './demoHelpers'
import { FloatingPet, Workbench } from '../src/App'
import type { Desktop } from '../src/desktop'
import {
  display, initialPreview, petFromSearch, pets, previewReducer, type PetId,
} from '../src/preview/model'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

function bridge() {
  const visible = new Set<PetId>()
  let changed = () => {}
  const stop = vi.fn()
  const host = {
    list: vi.fn(async () => [...visible]),
    watch: vi.fn(async (notify: () => void) => {
      changed = notify
      return stop
    }),
    show: vi.fn(async (id: PetId, open: boolean) => {
      if (open) visible.add(id)
      else visible.delete(id)
      changed()
    }),
    drag: vi.fn(async () => {}),
  } satisfies Desktop
  return { host, stop, changed: () => changed() }
}

it('leaves unknown routes in the workbench', () => {
  expect(petFromSearch('?pet=codex')).toBe(pets[0])
  expect(petFromSearch('?pet=antigravity')).toBe(pets[1])
  expect(petFromSearch('?pet=main')).toBeUndefined()
  expect(petFromSearch('')).toBeUndefined()
})

it('replays 35 → 8 → 8 → 85 without a duplicate or an invented zero', () => {
  const low = previewReducer(initialPreview, { type: 'sample', remaining: 8 })
  expect(display(low).pose).toBe('tired')
  const idle = previewReducer(low, { type: 'settle' })
  for (const remaining of [8, NaN, Infinity, -1, 101]) {
    expect(previewReducer(idle, { type: 'sample', remaining })).toBe(idle)
  }
  const restored = previewReducer(idle, { type: 'sample', remaining: 85 })
  expect(display(restored).pose).toBe('happy')
  expect(restored.remaining).toBe(85)
})

it('keeps quota demos, reactions and naps local to the selected pet', () => {
  vi.useFakeTimers()
  render(<Workbench />)
  expect(screen.queryByText('召唤到桌面')).toBeNull()
  openDemo('星星')
  toggleDemoPet('小白')
  demoAction('打个盹')
  toggleDemoPet('小白')
  toggleDemoPet('星星')
  demoAction('模拟低额')
  toggleDemoPet('星星')
  const white = within(screen.getByRole('article', { name: '小白' }))
  const star = () => within(screen.getByRole('article', { name: '星星' }))
  expect(white.getByText('只剩 8% 啦')).toBeTruthy()
  expect(star().getByText('35%')).toBeTruthy()
  act(() => vi.advanceTimersByTime(2200))
  expect(white.queryByText('只剩 8% 啦')).toBeNull()
  expect(white.getByText('8%')).toBeTruthy()
  toggleDemoPet('星星')
  demoAction('恢复额度')
  toggleDemoPet('星星')
  expect(white.getByText('又充满活力啦！')).toBeTruthy()
  expect(star().getByText('呼噜呼噜…')).toBeTruthy()
  toggleDemoPet('小白')
  demoAction('摸摸头')
  expect(star().getByText('再摸一下！')).toBeTruthy()
})

it('opens two different windows and reconciles an external close', async () => {
  const { host, stop } = bridge()
  const ui = render(<Workbench host={host} />)
  await waitFor(() => expect(host.list).toHaveBeenCalled())
  const white = within(screen.getByRole('article', { name: '小白' }))
  const star = within(screen.getByRole('article', { name: '星星' }))
  fireEvent.click(white.getByText('召唤到桌面'))
  await white.findByText('从桌面收起')
  fireEvent.click(star.getByText('召唤到桌面'))
  await star.findByText('从桌面收起')
  expect(host.show.mock.calls).toEqual([['codex', true], ['antigravity', true]])
  await act(() => host.show('codex', false))
  expect(white.getByText('召唤到桌面')).toBeTruthy()
  expect(star.getByText('从桌面收起')).toBeTruthy()
  ui.unmount()
  expect(stop).toHaveBeenCalledOnce()
})

it('ignores a delayed window snapshot after a newer one', async () => {
  const { host, changed } = bridge()
  let resolve!: (ids: PetId[]) => void
  const delayed = new Promise<PetId[]>(done => { resolve = done })
  host.list.mockReturnValueOnce(delayed).mockResolvedValueOnce(['codex'])
  render(<Workbench host={host} />)
  await waitFor(() => expect(host.list).toHaveBeenCalledOnce())
  await act(async () => changed())
  await act(async () => resolve([]))
  expect(screen.getByText('从桌面收起')).toBeTruthy()
})

it('reports native failures without blocking a retry', async () => {
  const { host } = bridge()
  host.show.mockRejectedValueOnce(new Error('creation failed'))
  render(<Workbench host={host} />)
  const first = within(screen.getByRole('article', { name: '小白' }))
  fireEvent.click(first.getByText('召唤到桌面'))
  await screen.findByRole('alert')
  fireEvent.click(first.getByText('召唤到桌面'))
  await first.findByText('从桌面收起')
  expect(screen.queryByRole('alert')).toBeNull()
})

it('moves the name tag and per-pet controls into the context menu', () => {
  const { host } = bridge()
  render(<FloatingPet pet={pets[1]} host={host} />)
  fireEvent.click(screen.getByLabelText('摸摸星星的头'))
  expect(screen.queryByLabelText('收起星星')).toBeNull()
  fireEvent.contextMenu(screen.getByLabelText('摸摸星星的头'))
  const tag = screen.getByTitle('按住名牌拖动')
  fireEvent.mouseDown(tag, { button: 2 })
  expect(host.drag).not.toHaveBeenCalled()
  fireEvent.click(screen.getByLabelText('收起星星'))
  expect(host.show).toHaveBeenCalledWith('antigravity', false)
})

it('clears a failed snapshot warning when the list is available again', async () => {
  const { host, changed } = bridge()
  host.list.mockRejectedValueOnce(new Error('temporarily unavailable'))
  render(<Workbench host={host} />)
  await screen.findByRole('alert')
  await act(async () => changed())
  expect(screen.queryByRole('alert')).toBeNull()
})
