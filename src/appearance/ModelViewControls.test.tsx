// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { autoView, type ModelInfo, type ModelSettings } from './model3d'
import { ModelViewControls } from './ModelViewControls'

afterEach(cleanup)

const model: ModelInfo = {
  assetId: 0, type: 'glb', view: { ...autoView, yaw: 90 }, animations: [], clips: {}, expressions: [],
}

it('adjusts only this draft, preserves other options and distinguishes automatic from author framing', () => {
  const change = vi.fn()
  let draft: ModelSettings = { packId: 'one', lightweight: true }
  const controls = (packId: string) => <ModelViewControls model={model} packId={packId} settings={draft} onChange={change} />
  const view = render(controls('one'))
  for (const [name, value] of [['水平朝向', '-180'], ['左右偏移', '0.5'], ['上下偏移', '-0.75'], ['画面缩放', '1.2']] as const) {
    fireEvent.change(screen.getByLabelText(name), { target: { value } })
    draft = change.mock.lastCall![0]
    view.rerender(controls('one'))
  }
  expect(draft).toEqual({ packId: 'one', lightweight: true, view: { yaw: -180, x: 0.5, y: -0.75, zoom: 1.2 } })
  fireEvent.click(screen.getByText('恢复自动取景'))
  expect(change).toHaveBeenLastCalledWith({ packId: 'one', lightweight: true, view: autoView })
  fireEvent.click(screen.getByText('跟随形象取景'))
  expect(change).toHaveBeenLastCalledWith({ packId: 'one', lightweight: true })
  view.rerender(controls('another'))
  expect(screen.getByLabelText('水平朝向').getAttribute('aria-valuetext')).toBe('90°')
  fireEvent.change(screen.getByLabelText('画面缩放'), { target: { value: '1.5' } })
  expect(change).toHaveBeenLastCalledWith({ packId: 'another', view: { ...model.view, zoom: 1.5 } })
  expect(model.view).toEqual({ ...autoView, yaw: 90 })
})
