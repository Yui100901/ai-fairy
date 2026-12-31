// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { canvasFrame, setFrame } from '../appearance/frame'
import { pets } from '../preview/model'
import { standard } from '../social/model'
import { FloatingPet } from './FloatingPet'
import { useAffection } from './affection'
import { stimulate, type Plan } from '../psychology/bridge'
vi.mock('../psychology/bridge',()=>({stimulate:vi.fn()}))
vi.mock('../psychology/useMind',()=>({useActivity:vi.fn(),useWindowMind:()=>({status:'ready',mind:{revision:1}})}))

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }))
vi.mock('@tauri-apps/api/core', () => ({ invoke }))
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {} }))
vi.mock('../appearance/drawFairy', () => ({ drawFairy: vi.fn() }))

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
})
afterEach(() => {
  cleanup()
  invoke.mockReset()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

const options:Parameters<typeof useAffection>[0] = { revision: 'a', enabled: true, available: true, watch: { id: 1, playing: true,requestMs:2400,sulkMs:3600 } }
const pass = (ms: number) => act(() => { vi.advanceTimersByTime(ms) })

it('uses only confirmed watches, does not extend a request on repeats, sulks once and recovers', () => {
  const pet = renderHook(useAffection, { initialProps: { ...options, watch: { id: 1, playing: false } } as typeof options })
  expect(pet.result.current.reaction).toBeUndefined()
  pet.rerender(options)
  expect(pet.result.current.reaction?.action).toBe('listening')
  pass(2300)
  pet.rerender(options)
  pass(100)
  expect(pet.result.current.reaction?.action).toBe('tired')
  pass(3600)
  expect(pet.result.current.reaction).toBeUndefined()
  pet.rerender({ ...options, watch: { id: 2, playing: true } })
  expect(pet.result.current.reaction).toBeUndefined()
  pass(180_000)
  // The same late receipt cannot restart a concluded story.
  pet.rerender({ ...options, watch: { id: 2, playing: true } })
  expect(pet.result.current.reaction).toBeUndefined()
  pet.rerender({ ...options, watch: { ...options.watch,id: 3, playing: true } })
  expect(pet.result.current.reaction?.action).toBe('listening')
})

it('keeps five minutes of quiet per opening and drops activity on pause, sleep or revision', () => {
  const a = renderHook(useAffection, { initialProps: options })
  const b = renderHook(useAffection, { initialProps: options })
  act(() => a.result.current.head(async()=>true))
  expect(a.result.current.reaction).toBeUndefined()
  expect(b.result.current.reaction?.action).toBe('listening')
  b.rerender({ ...options, available: false })
  expect(b.result.current.reaction).toBeUndefined()
  b.rerender(options)
  expect(b.result.current.reaction).toBeUndefined()
  pass(299_999)
  a.rerender({ ...options, watch: { id: 2, playing: true } })
  expect(a.result.current.reaction).toBeUndefined()
  pass(1)
  a.rerender({ ...options, watch: { ...options.watch,id: 3, playing: true } })
  expect(a.result.current.reaction?.action).toBe('listening')
  a.rerender({ ...options, enabled: false })
  expect(a.result.current.reaction).toBeUndefined()
  b.rerender({ ...options, revision: 'new', watch: { id: 4, playing: false } })
  expect(b.result.current.reaction).toBeUndefined()
  expect(vi.getTimerCount()).toBe(0)
})

it.each(['click', 'stroke'])('soothes the watcher by %s without sending mood, position or text', async how => {
  vi.mocked(stimulate).mockResolvedValue({revision:1,single:{soothed:true}} as Plan)
  let now = 1000
  const watch = { interaction: 5, segment: 0, role: 1, action: 'watch', start: 1000, duration: 800 }
  invoke.mockImplementation(async (name: string) => {
    if (name === 'my_life') return {
      prefs: { ...standard, caress: true, affection: true },
      reduced: false, social: true, pauseUntil: 0,
    }
    if (name === 'life_sample') return { now, watch:{requestMs:2400,sulkMs:3600}, walking: false, pointer: null, cue: now < 1800 ? watch : null }
    throw Error(name)
  })
  const host = {
    life: true, list: vi.fn(async () => []), watch: vi.fn(async () => vi.fn()), show: vi.fn(async () => {}),
    drag: vi.fn(async () => {}), interaction: vi.fn(async () => {}),
  }
  render(<FloatingPet pet={pets[0]} host={host} />)
  const button = screen.getByLabelText('摸摸小白的头')
  const canvas = button.querySelector('canvas')!
  const context = { getImageData: () => ({ data: Uint8ClampedArray.of(0, 0, 0, 255) }) }
  const ready = () => setFrame(canvas, canvasFrame(canvas, context as unknown as CanvasRenderingContext2D))
  vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 160, 160))
  ready()
  await act(async () => {})
  expect(screen.getByText('下一个轮到我吗？')).toBeTruthy()
  if (how === 'stroke') {
    now = 2000
    await act(async () => { await vi.advanceTimersByTimeAsync(2500) })
    expect(screen.getByText('哼，先歇一会儿…')).toBeTruthy()
    ready()
    for (const x of [40, 60, 40]) fireEvent.pointerMove(button, {
      pointerId: 1, isPrimary: true, pointerType: 'mouse', clientX: x, clientY: 50, buttons: 0,
    })
  } else fireEvent.click(button)
  await act(async()=>{})
  expect(stimulate).toHaveBeenCalledWith(expect.anything(),'touch.soothe.confirmed',expect.any(String),{watchId:5,sessionId:'watch-5'})
  expect(screen.getByText('好啦，不生气啦！')).toBeTruthy()
  now = 5000
  await act(async () => { await vi.advanceTimersByTimeAsync(2000) })
  expect(screen.getByRole('status').textContent).toBe('')
  const sample = invoke.mock.calls.filter(([name]) => name === 'life_sample').at(-1)![1].sample
  expect(sample.touch).toBe(1)
  expect(sample).not.toHaveProperty('mood')
  expect(sample).not.toHaveProperty('pointer')
  expect(sample).not.toHaveProperty('message')
})

it.each([['head', 45], ['body', 125]] as const)('retains a seated contact during a %s click and rechecks it at idle', async (_, y) => {
  const support = { edge: 'bottom', pose: 'sit', anchor: .72 }
  invoke.mockImplementation(async (name: string) => {
    if (name === 'my_life') return {
      prefs: { ...standard, perch: true }, reduced: false, social: false, pauseUntil: 0,
    }
    if (name === 'life_sample') return { now: 0, walking: false, pointer: null, cue: null, support }
    throw Error(name)
  })
  const host = { life: true, list: vi.fn(async () => []), watch: vi.fn(async () => vi.fn()),
    show: vi.fn(async () => {}), drag: vi.fn(async () => {}), interaction: vi.fn(async () => {}) }
  render(<FloatingPet pet={pets[0]} host={host} />)
  const button = screen.getByLabelText('摸摸小白的头')
  const canvas = button.querySelector('canvas')!
  vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 160, 160))
  const pixels = { width: 2, height: 2, data: new Uint8ClampedArray(16).fill(255) }
  const ready = () => setFrame(canvas, canvasFrame(canvas, { getImageData: () => pixels } as unknown as CanvasRenderingContext2D))
  ready()
  await act(async () => {})
  const last = () => invoke.mock.calls.filter(([name]) => name === 'life_sample').at(-1)![1].sample
  const body = last().body
  expect(body).not.toBeNull()
  fireEvent.click(button, { detail: 1, clientX: 75, clientY: y })
  await act(async () => { await vi.advanceTimersByTimeAsync(245) })
  expect(last()).toMatchObject({ body, busy: true, holdPerch: true })
  await act(async () => { await vi.advanceTimersByTimeAsync(2500) })
  ready()
  await act(async () => { await vi.advanceTimersByTimeAsync(245) })
  expect(last()).toMatchObject({ body, busy: false })
  expect(last()).not.toHaveProperty('holdPerch')
  fireEvent.contextMenu(button)
  expect(screen.getByRole('button', { name: '离开窗沿' })).toBeDefined()
})
