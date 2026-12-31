// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { invoke, isTauri } from '@tauri-apps/api/core'
import { afterEach, expect, it, vi } from 'vitest'
import type { Hotspot } from '../../appearance/hotspots'
import { Rehearsal } from './Rehearsal'
import { canReceive, gestureFrames } from './gestureTrace'
import { mirror, type Art } from './kit'

vi.mock('@tauri-apps/api/core', () => ({ isTauri: vi.fn(() => false), invoke: vi.fn() }))

const action = 'duet:give'
const zone: Hotspot = { action, id: 'letter', base: 'body', shape: 'rect', priority: 4,
  x: 0, y: 0, width: .5, height: 1, firstFrame: 4, lastFrame: 6, accepts: ['prop'] }
const sheet: Art = {
  picture: { file: new File([], 'mail.png'), width: 12, height: 4 },
  grid: { columns: 3, rows: 1, first: 0, last: 2, fps: 20, sequence: '0×2 1×2 2×3' },
  hotspots: [zone],
}
const idle = { picture: { file: new File([], 'rest.png'), width: 4, height: 4 } }
const art = { 'core:idle': idle, [action]: sheet }
const pixels = (left = 255, right = 0) => ({
  width: 2, height: 1, data: new Uint8ClampedArray([0, 0, 0, left, 0, 0, 0, right]),
}) as ImageData

afterEach(() => { cleanup(); vi.resetAllMocks(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers() })

it('tests the selected prop against the compiled frame, mirrored pixels, priority, fallback and deadline', () => {
  const log = gestureFrames('offer', art, zone)
  const open = log.filter(frame => canReceive(frame, zone, pixels(24)))
  expect(open.map(({ ms, frame }) => [ms, frame])).toEqual([[1000, 4], [1050, 5], [1100, 6], [3499, 6]])
  expect(log.at(-1)?.ms).toBe(3500)
  expect(canReceive(open[0]!, zone, pixels(23))).toBe(false)
  const other: Hotspot = { ...zone, id: 'bag', priority: 5, accepts: ['touch'] }
  const covered = { ...sheet, hotspots: [zone, other] }
  const flipped = mirror(sheet)
  const receive = (item: Art, mask = pixels(), spot = item.hotspots![0]!) =>
    gestureFrames('offer', { ...art, [action]: item }, spot).some(f => canReceive(f, spot, mask))
  expect(receive(covered)).toBe(false)
  expect(receive(flipped)).toBe(false)
  expect(receive(flipped, pixels(0, 255))).toBe(true)
  const invalid = { ...sheet, grid: { ...sheet.grid!, last: 9 } }
  expect(receive(invalid)).toBe(false)
  expect(gestureFrames('offer', { ...art, [action]: invalid }, zone)[2]).toMatchObject({
    key: 'core:idle', reason: expect.stringContaining('越界'),
  })
})

it('loops the authored cut at its source fps, including the last pre-timeout sample', () => {
  const item = { ...sheet, grid: { ...sheet.grid!, first: 1, fps: 10, sequence: '' },
    hotspots: [{ ...zone, action: 'interaction:swing', firstFrame: 2, lastFrame: 2 }] }
  const spot = item.hotspots[0]!
  const log = gestureFrames('offer', { [spot.action]: item }, spot)
  expect(log.slice(2, 6).map(f => [f.ms, f.frame, f.original])).toEqual([
    [800, 1, 1], [900, 2, 2], [1000, 1, 1], [1100, 2, 2],
  ])
  expect(log.at(-2)).toMatchObject({ ms: 3499, frame: 1 })
  expect(log.at(-1)?.key).toBe('无图片')
})

const click = (text: string) => fireEvent.click(screen.getByRole('button', { name: text }))
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
const select = (value: string) => fireEvent.change(screen.getByLabelText('手势脚本'), { target: { value } })
function mockCanvas() {
  const draws: number[] = []
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    canvas: { width: 2, height: 1 }, getImageData: () => pixels(),
    save() {}, restore() {}, clearRect() {},
    drawImage(image: ImageBitmap, sx: number) { if (image.width === 12) draws.push(sx / 4) },
  } as unknown as CanvasRenderingContext2D)
  return draws
}

it('plays held drawings in order without decoding every tick and releases on hide', async () => {
  vi.useFakeTimers()
  const draws = mockCanvas(), close = vi.fn()
  const decode = vi.fn(async () => ({ width: 12, height: 4, close }))
  vi.stubGlobal('createImageBitmap', decode)
  const only = { [action]: sheet }
  const view = render(<Rehearsal visible art={only} />)
  select('offer')
  click('下一步')
  click('下一步')
  await advance(0)
  expect(screen.queryByText(/可签收/)).toBeNull()
  click('播放手势')
  for (let i = 0; i < 6; i++) await advance(50)
  expect(draws).toEqual([0, 0, 1, 1, 2, 2, 2])
  expect(screen.getByText(/可签收 letter/)).toBeDefined()
  click('暂停试演')
  await advance(5000)
  expect(screen.getByText(/播放帧 6.*原画 2/)).toBeDefined()
  click('上一帧')
  expect(screen.getByText(/播放帧 5/)).toBeDefined()
  click('下一帧')
  click('下一步')
  expect(screen.getByText(/3499 毫秒.*可签收 letter/)).toBeDefined()
  expect(decode).toHaveBeenCalledOnce()
  click('播放手势')
  view.rerender(<Rehearsal visible={false} art={only} />)
  expect(close).toHaveBeenCalledOnce()
  expect(vi.getTimerCount()).toBe(0)
  expect(screen.queryByText(/可签收/)).toBeNull()
})

it('discards an old decode after changing gestures and never leaves its receipt active', async () => {
  const draws = mockCanvas(), close = vi.fn()
  let finish!: () => void
  vi.stubGlobal('createImageBitmap', () => new Promise(resolve => {
    finish = () => resolve({ width: 12, height: 4, close })
  }))
  render(<Rehearsal visible art={{ [action]: sheet }} />)
  select('offer')
  click('下一步')
  click('下一步')
  select('wake')
  await act(async () => finish())
  expect(close).toHaveBeenCalledOnce()
  expect(draws).toEqual([])
  expect(screen.queryByText(/可签收/)).toBeNull()
  expect(screen.getByText(/请先导入有效待机图/)).toBeDefined()
})

it('uses the chosen prop pose, not a visible idle target, and clears a receipt on a failed paint', async () => {
  vi.useFakeTimers()
  const rest = { ...idle, hotspots: [{ ...zone, id: 'bag', action: 'core:idle', firstFrame: 0, lastFrame: 0 }] }
  const read = vi.fn(() => pixels())
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    canvas: { width: 2, height: 1 }, getImageData: read,
    save() {}, restore() {}, clearRect() {}, drawImage() {},
  } as unknown as CanvasRenderingContext2D)
  vi.stubGlobal('createImageBitmap', async () => ({ width: 12, height: 4, close() {} }))
  render(<Rehearsal visible art={{ ...art, 'core:idle': rest }} />)
  select('offer')
  click('下一步')
  click('下一步')
  await advance(0)
  expect(screen.getByText(/可签收 bag/)).toBeDefined()
  fireEvent.change(screen.getByLabelText('签收姿势与热区'), { target: { value: action + '/letter' } })
  click('下一步')
  click('下一步')
  await advance(0)
  expect(screen.queryByText(/可签收/)).toBeNull()
  click('下一步')
  expect(screen.getByText(/可签收 letter/)).toBeDefined()
  read.mockImplementationOnce(() => { throw Error('lost canvas') })
  click('上一帧')
  expect(screen.getByText(/已停用命中检查/)).toBeDefined()
  expect(screen.queryByText(/可签收/)).toBeNull()
  click('下一步')
  expect(screen.getByText(/可签收 letter/)).toBeDefined()
  click('下一步')
  expect(screen.getByText(/超时，走默认分支/)).toBeDefined()
  expect(screen.queryByText(/可签收/)).toBeNull()
})

it('seeks within the returned native gesture without simulating again or issuing live input', async () => {
  vi.mocked(isTauri).mockReturnValue(true)
  vi.mocked(invoke).mockImplementationOnce(async (_, args) => ({
    jobId: (args as { jobId: string }).jobId, revision: 0,
    gesture: [{ ms: 125, stage: 'upset', note: '试算回应' }, { ms: 525, stage: 'idle', note: '回到待机' }],
  }))
  const draws = mockCanvas()
  vi.stubGlobal('createImageBitmap', async () => ({ width: 12, height: 4, close() {} }))
  render(<Rehearsal visible art={{ 'interaction:upset': { ...sheet, hotspots: [] } }} />)
  expect(await screen.findByText(/播放帧 0.*原画 0/)).toBeDefined()
  expect(screen.getByText(/125 毫秒.*试算回应/)).toBeDefined()
  fireEvent.change(screen.getByLabelText('手势进度'), { target: { value: '4' } })
  expect(screen.getByText(/325 毫秒.*试算回应/)).toBeDefined()
  expect(screen.getByText(/播放帧 4.*原画 2/)).toBeDefined()
  expect(draws).toEqual([0, 2])
  click('下一步')
  expect(screen.getByText(/525 毫秒.*回到待机/)).toBeDefined()
  expect(invoke).toHaveBeenCalledOnce()
  expect(invoke).toHaveBeenCalledWith('simulate_psychology', {
    jobId: expect.any(String), request: { gesture: 'slow' },
  })
})

it('keeps local artwork tools available without substituting a browser touch model', () => {
  render(<Rehearsal visible art={{}} />)
  expect(screen.getByText(/未连接 Rust 心理内核/)).toBeDefined()
  select('rapid')
  expect(screen.queryByLabelText('手势进度')).toBeNull()
  select('offer')
  expect(screen.getByLabelText('手势进度')).toBeDefined()
  expect(invoke).not.toHaveBeenCalled()
})

it('advances from release to the landing chosen by the native toss plan', async () => {
  const draws = mockCanvas()
  vi.stubGlobal('createImageBitmap', async () => ({ width: 12, height: 4, close() {} }))
  render(<Rehearsal visible art={{ 'interaction:land-soft': { ...sheet, hotspots: [] } }} />)
  vi.mocked(isTauri).mockReturnValue(true)
  vi.mocked(invoke).mockImplementationOnce(async (_, args) => ({
    schema: 1, requestId: (args as { request: { requestId: number } }).request.requestId,
    points: [[0, 0, 20], [195, 5, 0]], stages: [[0, 'falling'], [195, 'land-soft']],
    walls: [], spin: 0, reference: null, ms: 195,
  }))
  await act(async () => { select('gentle') })
  for (let i = 0; i < 4; i++) click('下一步')
  expect(await screen.findByText(/实际动作 interaction:land-soft.*播放帧 0/)).toBeDefined()
  expect(screen.getByText(/605 毫秒.*模拟单次落地回执/)).toBeDefined()
  click('下一帧')
  expect(draws).toEqual([0, 0])
  expect(invoke).toHaveBeenCalledOnce()
  expect(invoke).toHaveBeenCalledWith('rehearse_toss', { request: {
    schema: 1, requestId: expect.any(Number), preset: 'normal', side: 'bounce', speed: 0, height: 20,
  } })
})

it('shows only the latest sandboxed gesture and never sends live touch facts', async () => {
  vi.mocked(isTauri).mockReturnValue(true)
  const rpc = vi.mocked(invoke)
  let finish!: (value: unknown) => void
  rpc.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    .mockResolvedValueOnce(undefined)
    .mockImplementationOnce(async (_, args) => ({
      jobId: (args as { jobId: string }).jobId, revision: 0,
      gesture: [{ ms: 125, stage: 'upset', note: '连续逗弄试演' }],
    }))
  render(<Rehearsal art={{}} visible />)
  const first = rpc.mock.calls[0]![1] as { jobId: string }
  expect(first).toEqual({jobId: expect.any(String), request: {gesture:'slow'}})
  fireEvent.change(screen.getByLabelText('手势脚本'), {target: {value:'rapid'}})
  expect(await screen.findByText(/连续逗弄试演/)).toBeTruthy()
  await act(async () => {
    finish({jobId:first.jobId, revision:0, gesture:[{ms:800, stage:'weary', note:'旧轮次'}]})
  })
  expect(screen.queryByText(/旧轮次/)).toBeNull()
  expect(rpc.mock.calls.slice(1)).toEqual([
    ['cancel_psychology_simulation', {jobId:first.jobId}],
    ['simulate_psychology', {jobId:expect.any(String), request:{gesture:'rapid'}}],
  ])
})
