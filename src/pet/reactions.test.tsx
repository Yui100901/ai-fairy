// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { FloatingPet, Workbench } from '../App'
import type { Snapshot } from '../quota/api'
import { pets } from '../preview/model'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  localStorage.clear()
})

it('mirrors only the targeted pose and percentage and yields to do-not-disturb or recording', async () => {
  const messages: unknown[] = []
  const channels = new Set<Bus>()
  class Bus {
    constructor(readonly name: string) { channels.add(this) }
    onmessage?: (event: MessageEvent) => void
    postMessage(data: unknown) {
      if (this.name.includes('reactions')) messages.push(data)
      for (const other of channels) {
        if (this !== other && this.name === other.name) other.onmessage?.(new MessageEvent('message', { data }))
      }
    }
    close() { channels.delete(this) }
  }
  vi.stubGlobal('BroadcastChannel', Bus)
  let observedAt = Date.now()
  let push!: (value: Snapshot) => void
  let fullscreen = false
  let refresh!: () => void
  const sample = (remaining: number): Snapshot => ({
    runtime: 'codex', accountRef: 'acct-0000000000003333', observedAt: ++observedAt,
    items: [{ id: 'example', group: '示例组', window: '本周', remaining, unit: 'percent', resetAt: null }],
  })
  const host = {
    list: async () => ['codex' as const],
    show: vi.fn(), drag: vi.fn(),
    watch: async () => vi.fn(),
    quota: {
      read: async () => sample(35),
      watch: async (fn: typeof push) => { push = fn; return vi.fn() },
    },
    follow: {
      status: async () => ({ running: {}, autostart: false, fullscreen }),
      setAutostart: vi.fn(),
      watch: async (notify: () => void) => { refresh = notify; return vi.fn() },
    },
  }
  const main = render(<Workbench host={host} />)
  const pet = render(<FloatingPet pet={pets[0]} host={host} />)
  const other = render(<FloatingPet pet={pets[1]} host={host} />)
  fireEvent.click(screen.getByRole('tab', { name: '提醒与状态' }))
  const source = within(screen.getByLabelText('Codex 额度'))
  const line = () => within(pet.container).getByRole('status').textContent
  await act(async () => { fireEvent.click(source.getByText('启用查询')) })
  act(() => push(sample(8)))
  act(() => push(sample(8)))
  expect(messages).toEqual([{ id: 'codex', revision: 0, action: 'urgent', percent: 8 }])
  fireEvent.click(screen.getByRole('tab', { name: '我的精灵' }))
  expect(within(main.container).getByText('示例组 · 本周 · 额度还剩 8%')).toBeTruthy()
  expect(line()).toBe('额度还剩 8%')
  expect(within(other.container).getByRole('status').textContent).toBe('')
  fireEvent.click(screen.getByRole('tab', { name: '提醒与状态' }))
  fireEvent.click(screen.getByLabelText('本次勿扰'))
  expect(line()).toBe('')
  act(() => push(sample(0)))
  expect(line()).toBe('')
  fireEvent.click(screen.getByLabelText('本次勿扰'))
  fullscreen = true
  await act(async () => refresh())
  act(() => push(sample(0)))
  expect(line()).toBe('')
  fullscreen = false
  await act(async () => refresh())
  main.rerender(<Workbench host={host} recording />)
  act(() => push(sample(0)))
  expect(line()).toBe('')
  main.rerender(<Workbench host={host} />)
  act(() => push(sample(0)))
  expect(line()).toBe('这项额度已用尽')
  pet.rerender(<FloatingPet pet={pets[0]} host={host} recording />)
  act(() => push(sample(85)))
  expect(line()).toBe('聆听中…')
  fireEvent.click(screen.getByRole('tab', { name: '我的精灵' }))
  expect(within(main.container).getByText(/额度恢复啦/)).toBeTruthy()
  cleanup()
  expect(channels.size).toBe(0)
})
