// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { Zones } from './Zones'
import { slots, type Art } from './kit'
import { openFrames } from './paint'

vi.mock('./paint', () => ({ preview: () => () => {}, openFrames: vi.fn() }))
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.clearAllMocks() })

it('samples the clean, paused frame, reuses one decoder and discards suggestions when the artwork changes', () => {
  const data = new Uint8ClampedArray(100 * 100 * 4)
  for (let y = 10; y < 90; y++)
    for (let x = 20; x < 80; x++) data[(y * 100 + x) * 4 + 3] = 255
  const getImageData = vi.fn(() => ({ width: 100, height: 100, data }))
  const ctx = { getImageData } as unknown as CanvasRenderingContext2D
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx)
  const draw = vi.fn(() => ctx)
  const close = vi.fn()
  vi.mocked(openFrames).mockImplementationOnce((_, __, ___, ready) => {
    ready(draw)
    return close
  }).mockImplementationOnce((_, __, report) => {
    report('图片损坏')
    return () => {}
  })
  const slot = slots.find(s => s.key === 'land-soft')!
  const change = vi.fn<(item: Art) => void>()
  const item = {
    picture: { file: new File([], 'asset.png'), width: 300, height: 100 },
    grid: { columns: 3, rows: 1, first: 1, last: 2, fps: 10 },
  }
  const view = (art: Art) => <Zones slot={slot} item={art} visible change={change} reserved={[]} />
  const { rerender } = render(view(item))
  fireEvent.click(screen.getByLabelText(/逐帧标定局部热区/))
  expect(draw).toHaveBeenLastCalledWith(1)
  expect(getImageData).not.toHaveBeenCalled()
  fireEvent.click(screen.getByText('后一帧'))
  expect(draw).toHaveBeenLastCalledWith(2)
  fireEvent.click(screen.getByText('识别当前帧'))
  expect(getImageData).toHaveBeenCalledTimes(1)
  expect(change).not.toHaveBeenCalled()
  fireEvent.click(screen.getByText('全选候选'))
  fireEvent.click(screen.getByText('确认所选（2）'))
  const result = change.mock.calls[0]![0]
  expect(result.hotspots?.[0]).toMatchObject({ id: 'head', firstFrame: 2, lastFrame: 2 })
  expect(result.zoneNotes?.[0]).toMatchObject({ partId: 'head', source: 'offline' })
  rerender(view(result))
  expect(openFrames).toHaveBeenCalledTimes(1)
  expect(draw).toHaveBeenCalledTimes(2)
  fireEvent.click(screen.getByText('前一帧'))
  fireEvent.click(screen.getByText('识别当前帧'))
  expect(screen.getByText('全选候选')).toBeTruthy()
  rerender(view({ picture: { ...item.picture, file: new File([], 'bad.png') } }))
  expect(close).toHaveBeenCalledTimes(1)
  expect(draw).toHaveBeenCalledTimes(3)
  expect(screen.queryByText('全选候选')).toBeNull()
  expect(screen.getByText('图片损坏')).toBeTruthy()
  expect(screen.getByText('识别当前帧').hasAttribute('disabled')).toBe(true)
})
