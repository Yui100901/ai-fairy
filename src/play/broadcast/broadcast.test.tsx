// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { defaults } from '../../profiles/model'
import { mailScore, sample, starMail } from '../score'
import { arrange, scene } from './compose'
import { playhead, startOutput } from './clock'
import { LiveSource, Surface } from './LiveSource'

const { invoke, paint } = vi.hoisted(() => ({ invoke: vi.fn(), paint: vi.fn() }))
vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => false, invoke }))
vi.mock('../../appearance/drawFairy', () => ({ drawFairy: paint }))

const output = { width: 960, height: 540, fps: 12, captions: false, loop: true }
const pets = [...defaults().pets.slice(0, 2), { ...defaults().pets[0]!, id: 'dsh', name: '小鲸', appearance: 'dsh' as const }]
function program(entry: string) {
  const story = starMail.composites.find(c => c.id === 'starmail:' + entry)!
  const score = mailScore(story, Array(story.slots).fill(false))
  return arrange(score, pets.slice(0, story.slots))
}
const advance = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
const ctx = {
  save() {}, restore() {}, scale() {}, drawImage: vi.fn(), clearRect: vi.fn(), fillRect: vi.fn(),
  fillText: vi.fn(), strokeText: vi.fn(),
}
const blob = { size: 3, arrayBuffer: async () => Uint8Array.of(1, 2, 3).buffer } as Blob
const encodes = vi.fn<(cb: BlobCallback) => void>()
let watching = false
let id = 0
beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers()
  watching = false
  id = 0
  invoke.mockImplementation(async (command: string) => {
    if (command === 'start_broadcast') return { id: String(++id), url: 'local-source-' + id }
    if (command === 'broadcast_status') return watching
    if (command === 'broadcast_frame' || command === 'stop_broadcast') return
    throw Error('unexpected IPC')
  })
  encodes.mockImplementation(cb => cb(blob))
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx as unknown as CanvasRenderingContext2D)
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(encodes)
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

it('matches the public score for the snack, plane, and both relay legs, with no caption by default', async () => {
  for (const key of ['snack', 'paper', 'relay']) {
    const show = program(key)
    for (const ms of [0, 400, 800, 1200, 1700, 2400, 2800, 3200]) {
      const expected = sample(show.score, ms)
      const actual = scene(show, ms)
      expect(actual.roles).toEqual(expected.roles)
      if (expected.prop) expect(actual.prop?.x).toBeCloseTo(expected.prop.x * 960)
      else expect(actual.prop).toBeUndefined()
    }
  }
  const stage = document.createElement('canvas')
  const outside = document.createElement('span')
  outside.textContent = '私聊、工作和余额'
  document.body.append(stage, outside)
  const stop = startOutput(stage, program('relay'), output, undefined, vi.fn(), vi.fn())
  await advance()
  expect(ctx.drawImage).toHaveBeenCalledTimes(3)
  expect(ctx.fillText.mock.calls.map(c => c[0])).toEqual(['★'])
  stop()
  const again = startOutput(stage, program('relay'), { ...output, captions: true }, undefined, vi.fn(), vi.fn())
  await advance()
  expect(ctx.fillText.mock.calls.map(c => c[0])).toEqual(['★', '★', '星星出发！'])
  expect(invoke).not.toHaveBeenCalled()
  again()
  stage.remove()
  outside.remove()
})

it('keeps only one pending encode, skips missed time, and discards a late frame after stop', async () => {
  const session = { id: 'old', url: 'local' }
  let done!: BlobCallback
  encodes.mockImplementation(cb => { done = cb })
  const stop = startOutput(document.createElement('canvas'), program('snack'), output, session, vi.fn(), vi.fn())
  await advance(1600)
  expect(encodes).toHaveBeenCalledOnce()
  done(blob)
  await advance(2)
  expect(encodes).toHaveBeenCalledTimes(2)
  expect(paint.mock.calls.at(-1)![2]).toBeGreaterThanOrEqual(1.6)
  stop()
  done(blob)
  await advance(300)
  expect(invoke).toHaveBeenCalledOnce()
  expect(invoke).toHaveBeenCalledWith('broadcast_frame', Uint8Array.of(1, 2, 3),
    { headers: { 'x-fairy-id': 'old' } })
  expect(playhead(8510, 4000, true)).toBe(510)
  expect(playhead(4000, 4000, false)).toBeUndefined()
})

it('requires rights and substitution review, sleeps without a viewer and retires each address on rebuild and revoke', async () => {
  render(<Surface program={program('snack')} output={output} revision={7} />)
  await advance()
  const button = screen.getByText('启动本机直播源') as HTMLButtonElement
  expect(button.disabled).toBe(true)
  const permits = screen.getAllByRole('checkbox')
  fireEvent.click(permits[0]!)
  expect(button.disabled).toBe(true)
  fireEvent.click(permits[1]!)
  fireEvent.click(button)
  await advance()
  expect(screen.getByDisplayValue('local-source-1')).toBeTruthy()
  expect(encodes).not.toHaveBeenCalled()
  paint.mockClear()
  await advance(1000)
  expect(paint).not.toHaveBeenCalled()
  watching = true
  await advance(500)
  expect(encodes).toHaveBeenCalled()
  expect(encodes.mock.calls.length).toBeLessThanOrEqual(6)
  watching = false
  await advance(500)
  paint.mockClear()
  await advance(400)
  expect(paint).not.toHaveBeenCalled()
  watching = true
  await advance(500)
  expect(paint.mock.calls[0]![2]).toBeGreaterThan(1)
  fireEvent.click(screen.getByText('重建直播源'))
  await advance()
  expect(invoke).toHaveBeenCalledWith('stop_broadcast', { id: '1' })
  expect(screen.getByDisplayValue('local-source-2')).toBeTruthy()
  fireEvent.click(permits[0]!)
  expect(invoke).toHaveBeenCalledWith('stop_broadcast', { id: '2' })
  expect(screen.queryByDisplayValue('local-source-2')).toBeNull()
  expect(vi.getTimerCount()).toBe(0)
})

it('releases the scene and forgets permissions on costume changes and program replacement', async () => {
  const view = render(<LiveSource pets={pets} />)
  fireEvent.click(screen.getByText('OBS 直播预览'))
  fireEvent.click(screen.getAllByRole('checkbox')[0]!)
  await advance()
  fireEvent.change(screen.getByLabelText('已发布节目'), { target: { value: 'starmail/starmail:snack' } })
  await advance()
  fireEvent.click(screen.getByLabelText(/允许直播/))
  fireEvent.click(screen.getByLabelText(/已核对替代/))
  fireEvent.click(screen.getByText('启动本机直播源'))
  await advance()
  expect(screen.getByDisplayValue('local-source-1')).toBeTruthy()
  view.rerender(<LiveSource pets={pets.map(p => ({ ...p, revision: p.revision + 1 }))} />)
  await advance()
  expect(invoke).toHaveBeenCalledWith('stop_broadcast', { id: '1' })
  expect((screen.getByLabelText(/允许直播/) as HTMLInputElement).checked).toBe(false)
  fireEvent.change(screen.getByLabelText('已发布节目'), { target: { value: '' } })
  expect(screen.queryByLabelText(/允许直播/)).toBeNull()
  await advance(1) // Flush the native <details> toggle event.
  expect(vi.getTimerCount()).toBe(0)
})


it('blocks a known non-streamable model even when an ordinary demo could use a substitute', () => {
  const show = program('snack')
  const plan = {
    model: { license: '禁止直播' },
  } as import('../../appearance/pack').Plan
  show.score.plans = [new Map([['core:idle', plan]])]
  expect(() => arrange(show.score, show.cast)).toThrow('禁止直播')
})
