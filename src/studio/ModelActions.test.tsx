// @vitest-environment jsdom
import { useState } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { autoView, type ModelInfo, type ModelSettings } from '../appearance/model3d'
import { ModelActions, type ActionPreview } from './ModelActions'

afterEach(cleanup)
const model: ModelInfo = {
  type: 'glb', assetId: 0, clips: { idle: 0 }, view: autoView, expressions: [],
  animations: ['Breathe', 'Hop', 'Hop', ''].map((name, i) => ({ name, duration: i + 1 })),
}

it('edits and auditions bindings without persisting playback state or editing the source', () => {
  const changes = vi.fn()
  const states = vi.fn()
  function Harness() {
    const [settings, save] = useState<ModelSettings>()
    const [preview, play] = useState<ActionPreview>({ action: 'idle' })
    return <ModelActions model={model} packId="one" settings={settings} preview={preview}
      play={next => { play(next); states(next) }} change={next => { save(next); changes(next) }} />
  }
  render(<Harness />)
  const choose = (field: string, value: string) => fireEvent.change(screen.getByLabelText(field), { target: { value } })
  const click = (name: string) => fireEvent.click(screen.getByText(name))
  expect((screen.getByLabelText('标准动作') as HTMLSelectElement).options).toHaveLength(15)
  choose('对应片段', '1')
  choose('标准动作', 'touched')
  choose('对应片段', '2')
  expect(changes).toHaveBeenLastCalledWith({ packId: 'one', clips: { idle: 1, touched: 2 } })
  click('预览标准动作')
  expect(states).toHaveBeenLastCalledWith({ action: 'touched' })
  choose('动画片段', '3')
  click('点播片段')
  expect(states).toHaveBeenLastCalledWith({ action: 'idle', previewClip: 3 })
  click('停止播放')
  expect(states).toHaveBeenLastCalledWith({ action: 'idle', previewClip: null })
  click('恢复标准动作')
  expect(states).toHaveBeenLastCalledWith({ action: 'touched', previewClip: undefined })
  expect(changes).toHaveBeenCalledTimes(2)
  choose('对应片段', 'clear')
  expect(changes).toHaveBeenLastCalledWith({ packId: 'one', clips: { idle: 1, touched: null } })
  choose('对应片段', 'inherit')
  expect(changes).toHaveBeenLastCalledWith({ packId: 'one', clips: { idle: 1 } })
  click('恢复全部默认映射')
  expect(changes).toHaveBeenLastCalledWith(undefined)
  expect(model.clips).toEqual({ idle: 0 })
})

it('allows repair but no clip selection when a replacement has no animation', () => {
  const change = vi.fn()
  render(<ModelActions model={{ ...model, animations: [] }} packId="one"
    settings={{ packId: 'one', clips: { idle: 0 } }} preview={{ action: 'idle' }} change={change} play={vi.fn()} />)
  expect(screen.getByRole('alert').textContent).toMatch(/待机.*失效/)
  expect(screen.queryByLabelText('对应片段')).toBeNull()
  fireEvent.click(screen.getByText('恢复全部默认映射'))
  expect(change).toHaveBeenCalledWith(undefined)
})
