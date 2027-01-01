// @vitest-environment jsdom
import { useRef, useState } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { validHotspots, type Hotspot } from '../../appearance/hotspots'
import { FrameEditor } from './FrameEditor'
import type { ZoneNote } from './zoneDraft'

const old: Hotspot = { id: 'visor', base: 'head', x: .2, y: .2, width: .6, height: .6,
  priority: 8, accepts: ['grip'], shape: 'ellipse', action: 'core:idle' }
const changed = vi.fn<(zones: Hotspot[], notes: ZoneNote[]) => void>()
const mapped = vi.fn<(pairs: Record<string,string>) => void>()

function Editor({ initial = [], metadata = [], frame = 0, last = 0, ready = true, reserved }: {
  initial?: Hotspot[]; metadata?: ZoneNote[]; frame?: number; last?: number; ready?: boolean; reserved?: string[]
}) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const [zones, set] = useState(initial)
  const [notes, record] = useState(metadata)
  const [parts, map] = useState<Record<string, string>>({})
  return <FrameEditor canvasRef={canvas} ready={ready} action="core:idle" first={0} last={last}
    frame={frame} zones={zones} notes={notes} parts={parts} reserved={reserved}
    onChange={(zones, notes) => { changed(zones, notes); set(zones); record(notes) }}
    onParts={pairs => { mapped(pairs); map(pairs) }} />
}

beforeEach(() => {
  const data = new Uint8ClampedArray(100 * 100 * 4)
  for (let y = 5; y < 95; y++) {
    const start = y < 42 ? 22 : y < 46 ? 45 : 30
    for (let x = start; x < 100 - start; x++)
      data[(x + y * 100) * 4 + 3] = x === 49 && y === 49 ? 0 : 255
  }
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    getImageData: (x: number, y: number, w: number) => w === 1 ?
      { data: data.slice((x + y * 100) * 4, (x + y * 100) * 4 + 4) } : { width: 100, height: 100, data },
  } as unknown as CanvasRenderingContext2D)
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.clearAllMocks() })

const click = (name: string | RegExp) => fireEvent.click(screen.getByText(name, { selector: 'button' }))
const change = (name: string, value: string) => fireEvent.change(screen.getByLabelText(name), { target: { value } })
const value = (label: string) => (screen.getByLabelText(label) as HTMLInputElement).value
function pointer(type: string, x: number, y: number) {
  const canvas = screen.getByLabelText('当前帧段预览') as HTMLCanvasElement
  canvas.width = canvas.height = 100
  canvas.getBoundingClientRect = () => new DOMRect(0, 0, 100, 100)
  const e = new MouseEvent(type, { bubbles: true, clientX: x, clientY: y })
  fireEvent(canvas, Object.assign(e, { pointerId: 1, isPrimary: true }))
}
function drag(x: number, y: number, u: number, v: number) {
  pointer('pointerdown', x, y)
  pointer('pointermove', u, v)
  pointer('pointerup', u, v)
}

it('requires explicit approval, scopes a scan to its frame and keeps canonical ids separate from unique ids', () => {
  const { rerender } = render(<Editor frame={1} last={4} reserved={['head']} />)
  click('识别当前帧')
  expect(screen.getByText(/未识别，可手动/)).toBeTruthy()
  expect(changed).not.toHaveBeenCalled()
  click('拒绝本次候选')
  expect(mapped).not.toHaveBeenCalled()
  click('识别当前帧')
  rerender(<Editor frame={2} last={4} reserved={['head']} />)
  expect(screen.queryByText(/确认所选/)).toBeNull()
  click('识别当前帧')
  click('确认所选（2）')
  const zones = changed.mock.calls.at(-1)![0]
  expect(zones[0]).toMatchObject({ id: 'head-2', firstFrame: 2, lastFrame: 2 })
  expect(mapped).toHaveBeenLastCalledWith({ 'head-2': 'head', body: 'body' })
  expect(validHotspots(zones)).toBe(true)
  click('识别当前帧')
  expect(screen.getByText(/已有标定/)).toBeTruthy()
  expect(screen.queryByText(/确认所选/)).toBeNull()
  rerender(<Editor frame={3} last={4} reserved={['head']} />)
  click('复制到当前帧')
  expect(changed.mock.calls.at(-1)![0][2]).toMatchObject({ firstFrame: 3, lastFrame: 3 })
  expect(Object.values(mapped.mock.calls.at(-1)![0])).toEqual(['head', 'body', 'head'])
})

it('preserves authored locations, explicit locks and earlier priority when a suggestion is appended', () => {
  render(<Editor initial={[old]} metadata={[{ source: 'author', locked: true, partId: 'head' }]} />)
  expect(screen.getByLabelText('热区编号').closest('fieldset')?.disabled).toBe(true)
  drag(10, 10, 30, 30)
  expect(changed).not.toHaveBeenCalled()
  click('识别当前帧')
  expect(screen.getByText(/已有标定，保留原样 · 头部/)).toBeTruthy()
  click('确认所选（1）')
  const [zones, notes] = changed.mock.calls.at(-1)!
  expect(zones[0]).toBe(old)
  expect(notes[0]).toMatchObject({ source: 'author', locked: true })
  click('试触')
  pointer('pointerdown', 50, 52)
  expect(screen.getByText(/当前命中/).textContent).toContain('visor · 头部 · 作者 · 优先级 8 · 抓取')
  expect(value('热区编号')).toBe('visor')
  pointer('pointermove', 49, 49)
  expect(screen.getByText(/当前命中/).textContent).toContain('透明点透')
  expect(changed).toHaveBeenCalledTimes(1)
  fireEvent.click(screen.getByLabelText('锁定热区'))
  expect(screen.getByLabelText('热区编号').closest('fieldset')?.disabled).toBe(false)
})

it('edits a single PNG from scratch, clamps movement, resizes, mirrors and edits parts without renaming old triggers', () => {
  render(<Editor />)
  click('新增热区')
  change('标准部位', 'ear-left')
  expect(value('热区编号')).toBe('idle-1')
  expect(mapped).toHaveBeenLastCalledWith({ 'idle-1': 'ear-left' })
  drag(40, 30, 20, 10)
  expect(value('左')).toBe('0.2')
  expect(value('上')).toBe('0.1')
  click('移动')
  drag(20, 10, 100, 0)
  expect(+value('左')).toBeCloseTo(.8)
  expect(+value('上')).toBe(0)
  click('水平镜像')
  expect(+value('左')).toBeCloseTo(0)
  click('缩放')
  drag(20, 20, 40, 60)
  expect(+value('宽')).toBeCloseTo(.4)
  expect(+value('高')).toBeCloseTo(.6)
  change('部位编号', 'earring')
  change('热区编号', 'trigger')
  expect(mapped).toHaveBeenLastCalledWith({ trigger: 'earring' })
  expect(validHotspots(changed.mock.calls.at(-1)![0])).toBe(true)
  click('移除此热区')
  expect(mapped).toHaveBeenLastCalledWith({})
})

it('changes only the selected hotspot to grip without dropping prop, frames or bindings', () => {
  const belly: Hotspot = { ...old, id: 'belly', base: 'body', accepts: ['touch', 'prop'], firstFrame: 1, lastFrame: 2 }
  render(<Editor initial={[old, belly]} metadata={[{ source: 'author', locked: false },
    { source: 'author', partId: 'body', locked: true }]} frame={1} last={3} />)
  const shortcut = () => screen.getByRole('button', { name: '改为抓取，关闭触摸' })
  click(/^belly ·/)
  expect(shortcut().matches(':disabled')).toBe(true)
  expect(changed).not.toHaveBeenCalled()
  fireEvent.click(screen.getByLabelText('锁定热区'))
  change('宽', '0')
  expect(shortcut().matches(':disabled')).toBe(true)
  change('宽', '0.6')
  changed.mockClear()
  fireEvent.click(shortcut())
  expect(changed).toHaveBeenCalledOnce()
  const [zones, notes] = changed.mock.lastCall!
  expect(zones).toEqual([old, { ...belly, accepts: ['prop', 'grip'] }])
  expect(notes[1]).toMatchObject({ source: 'manual', partId: 'body', locked: false })
  expect(mapped).toHaveBeenLastCalledWith({ belly: 'body' })
  expect(screen.getByText(/普通点击不会带上热区编号/).textContent).toContain('belly')
  expect(validHotspots(zones)).toBe(true)
})

it('does not implicitly bind a part when editing an id or locking an existing trigger', () => {
  render(<Editor initial={[{ ...old, id: 'head' }]} />)
  fireEvent.click(screen.getByLabelText('锁定热区'))
  expect(mapped).toHaveBeenLastCalledWith({})
  fireEvent.click(screen.getByLabelText('锁定热区'))
  change('热区编号', 'ear-left')
  change('热区编号', 'ear-left-clip')
  expect(value('部位编号')).toBe('')
  expect(mapped).toHaveBeenLastCalledWith({})
})

it('keeps low-confidence guesses unchecked, invalidates them when the source changes, and enforces whole-pack capacity', () => {
  const reserved = Array.from({ length: 63 }, (_, i) => 'elsewhere-' + i)
  const { rerender } = render(<Editor reserved={reserved} />)
  change('离线模板', 'quadruped')
  click('识别当前帧')
  expect(screen.getByText('确认所选（0）').hasAttribute('disabled')).toBe(true)
  click('全选候选')
  expect(screen.getByText(/还可添加 1 项/)).toBeTruthy()
  expect(screen.getByText('确认所选（2）').hasAttribute('disabled')).toBe(true)
  rerender(<Editor ready={false} reserved={reserved} />)
  expect(screen.queryByText(/确认所选/)).toBeNull()
  expect(screen.getByText('识别当前帧').hasAttribute('disabled')).toBe(true)
  click('新增热区')
  expect(screen.getByText('新增热区').hasAttribute('disabled')).toBe(true)
  expect(screen.getByText('复制为新热区').hasAttribute('disabled')).toBe(true)
})
