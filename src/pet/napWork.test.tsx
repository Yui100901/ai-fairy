// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Desktop } from '../desktop'
import { dshPet, pets, type Pet } from '../preview/model'
import { defaults, type Visual } from '../profiles/model'
import { standard } from '../social/model'
import { FloatingPet } from './FloatingPet'

const invoke = vi.hoisted(() => vi.fn())
vi.mock('@tauri-apps/api/core', () => ({ invoke, isTauri: () => true }))
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {} }))
vi.mock('../appearance/drawFairy', () => ({ drawFairy: vi.fn() }))

const channels = new Set<Port>()
class Port {
  constructor(readonly name: string) { channels.add(this) }
  onmessage?: (event: MessageEvent) => void
  postMessage() {}
  close() { channels.delete(this) }
}
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  vi.stubGlobal('BroadcastChannel', Port)
  vi.stubGlobal('matchMedia', () => Object.assign(new EventTarget(), { matches: true }))
  vi.stubGlobal('CanvasRenderingContext2D', class {})
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    clearRect() {}, drawImage() {},
    getImageData: () => ({ width: 2, height: 2, data: new Uint8ClampedArray(16).fill(255) }),
  } as unknown as CanvasRenderingContext2D)
})
afterEach(() => {
  cleanup()
  channels.clear()
  invoke.mockReset()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

function opening(pet: Pet, revision: number, copies: number[] = []) {
  const visual: Visual = { ...defaults().pets[0]!, id: pet.id, name: pet.name, revision, group: { mode: 'free', copies } }
  const host: Desktop = {
    life: true, openChat: vi.fn(), list: vi.fn(), watch: vi.fn(), show: vi.fn(), drag: vi.fn(),
    profiles: { list: vi.fn(), visual: async () => visual, watch: async () => () => {}, update: vi.fn(), recover: vi.fn() },
  }
  const { container } = render(<FloatingPet host={host} pet={pet} />)
  const member = (i = 0) => container.querySelector<HTMLButtonElement>('[data-member="' + i + '"]')!
  return {
    host, member,
    stage: (i = 0) => member(i).dataset.sleepStage,
    nest: () => !!member().querySelector('.fairy-nest:not([hidden])'),
    notice: () => within(container).getByRole('status').textContent,
    pick(label: string, i = 0) {
      fireEvent.contextMenu(member(i))
      fireEvent.click(within(container).getByText(label))
    },
    work(action: string) {
      const data = { id: pet.id, revision, action }
      act(() => {
        for (const port of [...channels]) {
          if (port.name === 'ai-fairy:reactions:v1') port.onmessage?.(new MessageEvent('message', { data }))
        }
      })
    },
  }
}

async function desk() {
  const samples: { revision: number; busy: boolean; night?: { turn?: number; enter?: boolean } }[] = []
  const response = { now: 0, walking: false, pointer: null, cue: null }
  const peer = { goodnight: undefined as number | undefined }
  invoke.mockImplementation(async (command, args) => {
    if (command === 'my_life') return { social: true, prefs: { ...standard, sleepNest: true, goodnight: true },
      ability: null, reduced: false, pauseUntil: 0 }
    if (command !== 'life_sample') throw new Error(command)
    const sample = args.sample
    samples.push(sample)
    if (sample.revision !== 2) return response
    // Native cancels an outstanding reservation when the peer stops offering availability.
    if (!sample.night) peer.goodnight = undefined
    return { ...response, ...peer }
  })
  const a = opening(pets[0], 1), b = opening(pets[1], 2), c = opening(dshPet, 3, [1, .75])
  await act(async () => {})
  return { a, b, c, samples, peer, stages: () => [a.stage(), b.stage(), c.stage()] }
}

it('keeps three staggered naps independent through repeated wake gestures and targeted work', async () => {
  const { a, b, c, stages, samples } = await desk()
  a.pick('打个盹')
  await advance(200)
  b.pick('打个盹')
  await advance(200)
  c.pick('打个盹')
  await advance(100)
  expect(stages()).toEqual(['sleep-deep', 'sleep-enter', 'sleep-enter'])
  await advance(200)
  expect(stages()).toEqual(['sleep-deep', 'sleep-deep', 'sleep-enter'])
  await advance(200)
  expect(stages()).toEqual(['sleep-deep', 'sleep-deep', 'sleep-deep'])
  await advance(210)
  expect([a.nest(), b.nest(), c.nest()]).toEqual([true, true, true])
  expect(samples.filter(s => s.night?.enter).map(s => s.revision)).toEqual([1, 2, 3])
  fireEvent.click(a.member())
  b.pick('叫醒')
  await advance(400)
  fireEvent.click(a.member())
  fireEvent.doubleClick(a.member())
  b.work('work-waiting')
  expect(stages()).toEqual(['sleep-rise', undefined, 'sleep-deep'])
  expect(b.notice()).toContain('等待处理')
  expect([a.nest(), b.nest(), c.nest()]).toEqual([false, false, true])
  c.work('work-done')
  expect(c.nest()).toBe(false)
  expect(c.notice()).toContain('工作完成')
  b.work('clear')
  c.work('clear')
  await advance(600)
  await advance(2000)
  expect(stages()).toEqual([undefined, undefined, undefined])
  expect(a.host.openChat).not.toHaveBeenCalled()
  expect(samples.filter(s => s.night?.enter)).toHaveLength(3)
  expect(document.querySelector('.fairy-nest')).toBeNull()
})

it('never reopens a peer greeting after work starts and clears between polls, even with two sleeping copies', async () => {
  const { a, b, c, peer, samples } = await desk()
  a.pick('打个盹')
  c.pick('打个盹', 1)
  c.pick('打个盹', 2)
  await advance(500)
  await advance(1160)
  expect(samples.filter(s => s.night?.enter).map(s => s.revision)).toEqual([1])
  peer.goodnight = 1680
  await advance(20)
  expect(b.notice()).toContain('晚安')
  b.work('work-busy')
  expect(b.notice()).toContain('工作进行中')
  await advance(60)
  b.work('clear')
  expect(b.notice()).not.toContain('晚安')
  await advance(150)
  expect(b.notice()).not.toContain('晚安')
  await advance(210)
  expect(peer.goodnight).toBeUndefined()
  expect(samples.filter(s => s.revision === 2).at(-1)?.night).toEqual({})
  expect([a.stage(), c.stage(1), c.stage(2)]).toEqual(['sleep-deep', 'sleep-deep', 'sleep-deep'])
  expect(c.stage()).toBeUndefined()
})
