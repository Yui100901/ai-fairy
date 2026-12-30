// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Workbench } from '../src/App'
import { getFrame } from '../src/appearance/frame'
import { FloatingPet } from '../src/pet/FloatingPet'
import { dshPet, pets } from '../src/preview/model'
import { demoAction, openDemo } from './demoHelpers'

vi.mock('../src/appearance/drawFairy', () => ({ drawFairy: vi.fn() }))
const messages: { cue: string; pet: string; frame?: { action: string } }[] = []
const peers = new Set<Bus>()
class Bus {
  constructor(readonly name: string) { peers.add(this) }
  onmessage?: (event: MessageEvent) => void
  postMessage(data: unknown) {
    if (this.name === 'ai-fairy:demo:v1') messages.push(data as typeof messages[number])
    for (const peer of peers) {
      if (peer !== this && peer.name === this.name) peer.onmessage?.(new MessageEvent('message', { data }))
    }
  }
  close() { peers.delete(this) }
}
beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('BroadcastChannel', Bus)
  vi.stubGlobal('CanvasRenderingContext2D', class {})
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({} as CanvasRenderingContext2D)
})
afterEach(() => {
  cleanup()
  peers.clear()
  messages.length = 0
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.useRealTimers()
})
const advance = (ms: number) => act(() => { vi.advanceTimersByTime(ms) })
const link = () => fireEvent.click(screen.getByRole('checkbox', { name: '联动桌面' }))
const panel = () => screen.getByRole('tabpanel', { name: '动作演示' })
async function setup() {
  const host = { list: async () => ['codex', 'antigravity', 'dsh'], watch: async () => vi.fn(), drag: vi.fn(), show: vi.fn() }
  const actors = [...pets, dshPet].map(pet => render(<FloatingPet pet={pet} host={host} />))
  await act(async () => { render(<Workbench host={host} />) })
  return actors.map(({ container, unmount }) => ({
    container, unmount, bubble: () => within(container).getByRole('status').textContent,
    frame: () => getFrame(container.querySelector('canvas')!),
  }))
}

it('requires two ready windows, acknowledges actual painted frames and releases both on interruption', async () => {
  const [a, b, other] = await setup()
  openDemo('星星')
  link()
  expect(within(panel()).getAllByText(/已就绪/)).toHaveLength(2)
  const before = a!.frame()
  demoAction('传纸团')
  expect(a!.bubble()).toBe('接住！')
  expect(a!.frame()).toBeTruthy()
  expect(a!.frame()).not.toBe(before)
  expect(b!.bubble()).toBe('')
  expect(within(panel()).getAllByText(/已播放/)).toHaveLength(1)
  advance(320)
  advance(680)
  expect(b!.bubble()).toBe('接到啦！')
  expect(within(panel()).getAllByText(/已播放/)).toHaveLength(2)
  advance(520)
  expect(b!.bubble()).toBe('还给你！')
  expect(other!.bubble()).toBe('')
  expect(messages.some(m => m.pet === 'dsh')).toBe(false)
  a!.unmount()
  expect(b!.bubble()).toBe('')
  advance(900)
  expect(messages.filter(m => m.cue === 'paint').map(m => m.pet)).toEqual(['codex', 'antigravity', 'antigravity'])
})

it('explains a failed channel and supports a new, explicitly requested round after recovery', async () => {
  const [a] = await setup()
  openDemo('星星')
  vi.stubGlobal('BroadcastChannel', undefined)
  link()
  expect(panel().textContent).toContain('通道不可用')
  demoAction('传纸团')
  expect(a!.bubble()).toBe('')
  demoAction('取消传球')
  advance(860)
  vi.stubGlobal('BroadcastChannel', Bus)
  demoAction('重新检查小窗')
  expect(panel().textContent).toContain('已就绪')
  demoAction('传纸团')
  expect(a!.bubble()).toBe('接住！')
  link()
  expect(a!.bubble()).toBe('')
  advance(3000)
  expect(messages.filter(m => m.cue === 'paint')).toHaveLength(1)
})

it('does not count ready messages or an empty canvas as successful playback', async () => {
  vi.stubGlobal('CanvasRenderingContext2D', undefined)
  const [, b] = await setup()
  openDemo('星星')
  link()
  demoAction('传纸团')
  expect(panel().textContent).toContain('等待小窗首帧')
  advance(320)
  expect(panel().textContent).toContain('未收到上一步画面')
  advance(680)
  expect(b!.bubble()).toBe('')
  expect(messages.filter(m => m.cue === 'paint')).toEqual([])
})
