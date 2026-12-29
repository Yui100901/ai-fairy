// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, expect, it } from 'vitest'
import { autoView, displayOrder, playbackClip, type ModelInfo } from '../src/appearance/model3d'
import { bindModel } from '../src/solo/model'
import { ModelConsent, modelReady, type ModelDecision, type ModelTerms } from '../src/solo/ModelConsent'

afterEach(cleanup)

const model: ModelInfo = {
  type: 'glb', assetId: 0, view: autoView, clips: { touched: 2, idle: 1 }, expressions: [],
  animations: ['', 'Wave', 'Wave'].map(name => ({ name, duration: 1 })),
}

it('binds to the receiving asset by index and leaves renderer fallbacks available', () => {
  const source = { mode: '3d', view: { yaw: -15, zoom: 1.2, x: .2, y: -.5 }, clips: { touched: null, playing: 0 } }
  const bound = bindModel('recipient', model, true, source)
  expect(bound).toEqual({ ...source, packId: 'recipient' })
  expect(playbackClip(model, 'playing', bound).index).toBe(0)
  expect(playbackClip(model, 'touched', bound).index).not.toBe(2)
  expect(playbackClip(model, 'idle', bound).index).toBe(1)
  const plan = { candidates: [{}], posterAvailable: true, model }
  expect(displayOrder(plan, 'recipient', bound)).toEqual(['3d', '2d', 'poster', 'builtin'])
  expect(displayOrder({ ...plan, candidates: [] }, 'recipient', bound)).toEqual(['3d', 'poster', 'builtin'])
  expect(displayOrder(plan, 'recipient', { ...bound, mode: '2d' })).toEqual(['2d', 'poster', 'builtin'])
  for (const invalid of [{ ...source, packId: 'other' }, { previewClip: 0 }, { mode: 'unknown' },
    { clips: { idle: 3 } }, { clips: { idle: 'Wave' } }, { clips: { bad: 0 } }, { clips: [] },
    { view: { ...autoView, zoom: 10 } }]) {
    expect(() => bindModel('recipient', model, true, invalid)).toThrow()
  }
  expect(() => bindModel('recipient', model, false, source)).toThrow()
})

const terms: ModelTerms = {
  name: '示例', authors: ['演示作者'], conditions: 'additionalGrant',
  digest: 'a'.repeat(64), images: 2, clips: 3, license: 'https://example.com/license', flat: true,
}
function Panel({ terms }: { terms: ModelTerms }) {
  const [value, set] = useState<ModelDecision>()
  return <>
    <ModelConsent terms={terms} value={value} update={set} />
    <button disabled={!modelReady(terms, value)}>继续</button>
  </>
}
const ready = () => !(screen.getByText('继续') as HTMLButtonElement).disabled

it('requires evidence and explicit confirmation again after editing or changing models', () => {
  const { rerender } = render(<Panel terms={terms} />)
  expect(screen.queryByRole('link')).toBeNull()
  expect(ready()).toBe(false)
  fireEvent.click(screen.getByLabelText('携带原始三维模型'))
  fireEvent.click(screen.getByRole('checkbox'))
  expect(ready()).toBe(false)
  fireEvent.change(screen.getByLabelText('另行授权说明'), { target: { value: '允许随此软件分发，许可编号 2026-001' } })
  expect(ready()).toBe(false)
  fireEvent.click(screen.getByRole('checkbox'))
  expect(ready()).toBe(true)
  rerender(<Panel terms={{ ...terms, digest: 'b'.repeat(64) }} />)
  expect(ready()).toBe(false)
})

it('blocks prohibited models, with a separate choice only for mixed appearances', () => {
  const denied = { ...terms, conditions: 'denied' as const }
  const { rerender } = render(<Panel terms={denied} />)
  expect(screen.queryByText('携带原始三维模型')).toBeNull()
  fireEvent.click(screen.getByLabelText('仅使用已获授权的二维形象'))
  expect(ready()).toBe(true)
  expect(screen.getByText(/移除模型/)).toBeTruthy()
  rerender(<Panel terms={{ ...denied, flat: false }} />)
  expect(ready()).toBe(false)
  expect(screen.queryByRole('radio')).toBeNull()
})
