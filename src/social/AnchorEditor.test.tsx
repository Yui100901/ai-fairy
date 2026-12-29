// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { builtinAdapter } from '../appearance/builtin'
import type { RenderFrame } from '../appearance/frame'
import type { RenderContext } from '../appearance/renderer'
import { defaults } from '../profiles/model'
import { AnchorEditor } from './AnchorEditor'
import { abilityFor, type Ability } from './model'

vi.mock('../appearance/builtin', () => ({ builtinAdapter: { capabilities: {}, start: vi.fn() } }))

const pet = defaults().pets[0]!
const frame: RenderFrame = {
  aspect: .5, rect: { x: .25, y: 0, width: .5, height: 1 },
  regions: [], alphaAt: () => 255, copyTo() {},
}

let player: RenderContext
beforeEach(() => {
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  vi.mocked(builtinAdapter.start).mockImplementation(ctx => {
    player = ctx
    ctx.publish(() => frame)
    return { dispose() {} }
  })
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

function preview() {
  const edited = vi.fn()
  function Editor() {
    const [value, set] = useState<Ability>(() => abilityFor(pet))
    return <AnchorEditor pet={pet} value={value} change={next => { edited(next); set(next) }} />
  }
  const view = render(<Editor />)
  const dot = view.container.querySelector<HTMLSpanElement>('.anchor-dot')!
  const canvas = view.container.querySelector('canvas')!
  return { view, dot, canvas, edited }
}

it('adjusts capability levels, mirrors and selects a local point without reloading the player', () => {
  const { dot, canvas, edited } = preview()
  const change = (name: string, value: string) => fireEvent.change(screen.getByLabelText(name), { target: { value } })
  expect(edited).not.toHaveBeenCalled()
  change('承重等级', '2')
  expect(screen.getByText(/还需勾选/)).toBeTruthy()
  fireEvent.click(screen.getByLabelText('会飞'))
  change('搭乘重量', '1')
  change('二维横向', '0.25')
  change('二维纵向', '0.3')
  expect(dot.style.left).toBe('37.5%')
  expect(dot.style.top).toBe('30%')
  fireEvent.click(screen.getByLabelText('水平镜像二维接点'))
  expect(dot.style.left).toBe('62.5%')
  change('预览缩放', '1.25')
  vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue(new DOMRect(50, 20, 200, 200))
  edited.mockClear()
  fireEvent.click(canvas, { detail: 1, clientX: 70, clientY: 80 })
  expect(edited).not.toHaveBeenCalled() // letterbox
  fireEvent.click(canvas, { detail: 1, clientX: 125, clientY: 120 })
  expect(edited).toHaveBeenCalledWith({
    ...abilityFor(pet), x: .75, y: .5, mirror: true, flies: true, capacity: 2, mass: 1,
  })
  expect(dot.style.left).toBe('37.5%')
  expect(builtinAdapter.start).toHaveBeenCalledTimes(1)
})

it('tracks a projected node and immediately retires lost, unsupported or replaced anchors', () => {
  const { dot, view } = preview()
  const model = { ...frame, project: (node: string) => node === 'ring' ? { x: .4, y: .7 } : undefined }
  act(() => player.publish(() => model))
  expect(dot.hidden).toBe(true)
  expect(screen.getByRole('status').textContent).toContain('请填写')
  const input = screen.getByLabelText('三维节点名')
  fireEvent.change(input, { target: { value: 'missing' } })
  expect(screen.getByRole('status').textContent).toContain('找不到')
  fireEvent.change(input, { target: { value: 'ring' } })
  expect(dot.hidden).toBe(false)
  expect(dot.style.left).toBe('40%')
  act(() => player.publish(() => ({ ...model, project: () => ({ x: .6, y: .1 }) })))
  expect(dot.style.left).toBe('60%')
  act(() => player.invalidate())
  expect(dot.hidden).toBe(true)
  act(() => player.publish(() => frame))
  expect(dot.hidden).toBe(true)
  expect(screen.getByRole('status').textContent).toContain('清空节点名')
  expect(builtinAdapter.start).toHaveBeenCalledTimes(1)
  view.rerender(<AnchorEditor pet={{ ...pet, packId: 'changed' }}
    value={{ ...abilityFor(pet), flies: true, capacity: 3 }} change={vi.fn()} />)
  expect(screen.getByRole('alert').textContent).toContain('原接点失效')
  expect((screen.getByLabelText('承重等级') as HTMLSelectElement).value).toBe('0')
})
