// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { PartRule } from '../../appearance/partBindings'
import { defaults } from '../../profiles/model'
import type { Pack } from '../../wardrobe/Preview'
import type { VisionCandidate } from '../vision/client'
import type { InstalledFramesProps } from './InstalledFrames'
import { PartStudio, type PartStudioProps } from './PartStudio'

// Start at the offline review boundary. No image, provider or native calls.
const frame = { action: 'core:idle', frame: 0, view: 'flat' as const }
const ear: VisionCandidate = {
  ...frame, partId: 'ear-left', base: 'head', shape: 'ellipse', x: .74, y: .1, width: .12, height: .2,
  confidence: .73, uncertain: false, suggestion: { action: 'happy', emotion: 'joy', line: '听到啦' },
}
vi.mock('./InstalledFrames', () => ({
  InstalledFrames: ({ onFrames, onChange }: InstalledFramesProps) => <>
    <button onClick={() => onFrames?.([{ ...frame, frameScoped: false, capture: vi.fn() }])}>准备画面</button>
    <button onClick={() => onChange([], {}, [])}>清空标注</button>
  </>,
}))
vi.mock('../vision/PartVision', async () => {
  const { Compare } = await import('../vision/Compare')
  return { PartVision: ({ revision, frames, onApply }: React.ComponentProps<typeof Compare> & { revision: number }) =>
    frames.length ? <Compare key={revision} frames={frames} images={['offline']} reset={() => {}}
      draft={{ candidates: [ear], discarded: 0, unsafeSuggestions: 0, problems: [] }} onApply={onApply} /> : null }
})
const save = vi.fn<PartStudioProps['onSave']>()
const dirty = vi.fn()
const pet = { ...defaults().pets[0]!, packId: 'demo' }
const previous: PartRule = { id: 'keep', partId: 'ear-left', gesture: 'tap', line: '原句' }
const pack: Pack = {
  packId: 'demo', displayName: '测试', attribution: '', actions: ['idle'], counts: { idle: 1 },
  kinds: ['still'], hasAudio: false, hasPoster: false, bytes: 256, warnings: [], regions: [],
  interactions: { rules: [previous] },
}
const props = { pet, pack, chat: undefined, onSave: save, onDirty: dirty }
const button = (name: string | RegExp) => screen.getByRole('button', { name }) as HTMLButtonElement
const tap = (name: string | RegExp) => fireEvent.click(button(name))
const field = (name: string) => screen.getByLabelText(name) as HTMLInputElement
const offers = () => screen.queryByRole('region', { name: '待选反馈建议' })
function choose(keep = true) {
  tap('准备画面')
  if (keep) fireEvent.click(screen.getByLabelText(/一并保留建议/))
  fireEvent.click(screen.getByLabelText('采纳此项'))
  tap(/加入编辑草稿/)
}
afterEach(() => { cleanup(); vi.resetAllMocks() })

it.each(['author', 'owner'])('reviews a retained suggestion before appending to %s rules and saving separately', async source => {
  const old = source === 'author' ? previous : { ...previous, id: 'my-rule', line: '自己的台词' }
  const owner = source === 'author' ? pet :
    { ...pet, partDesigns: { demo: { packId: 'demo', interactions: { rules: [old] } } } }
  render(<PartStudio {...props} pet={owner} />)
  choose()
  expect(offers()?.textContent).toContain('听到啦')
  expect(button('保存部位互动').disabled).toBe(true)
  expect(dirty).toHaveBeenLastCalledWith(true)
  tap('复核建议')
  expect(button('撤销').disabled).toBe(true)
  expect(field('反馈动作').value).toBe('core:happy')
  expect(field('反馈情绪').value).toBe('joy')
  expect(field('自写短句').value).toBe('听到啦')
  fireEvent.change(field('自写短句'), { target: { value: '未应用' } })
  tap('取消复核')
  expect(offers()?.textContent).toContain('听到啦')
  tap('复核建议')
  expect(field('自写短句').value).toBe('听到啦')
  const id = field('规则编号').value
  fireEvent.change(field('规则编号'), { target: { value: old.id } })
  expect(button('追加到规则草稿').disabled).toBe(true)
  fireEvent.change(field('规则编号'), { target: { value: id } })
  fireEvent.change(field('自写短句'), { target: { value: ' 有空格' } })
  expect(button('追加到规则草稿').disabled).toBe(true)
  fireEvent.change(field('自写短句'), { target: { value: '耳朵动了' } })
  tap('追加到规则草稿')
  expect(offers()).toBeNull()
  expect(save).not.toHaveBeenCalled()
  tap('撤销')
  expect(offers()).toBeTruthy()
  tap('重做')
  expect(offers()).toBeNull()
  await act(async () => { tap('保存部位互动') })
  const result = save.mock.lastCall![0]!
  expect(result.interactions.rules).toEqual([old, {
    id: expect.any(String), partId: 'ear-left', gesture: 'tap', action: 'core:happy', emotion: 'joy', line: '耳朵动了',
  }])
  expect(result.interactions.rules![1]!.id).not.toBe(old.id)
  expect(result.hotspots).toHaveLength(1)
  expect(JSON.stringify(result)).not.toMatch(/suggestion|听到啦|confidence/)
  expect(pack.interactions?.rules).toEqual([previous])
})

it('never queues an unchecked suggestion and keeps only the geometry when declined', async () => {
  render(<PartStudio {...props} />)
  choose(false)
  expect(offers()).toBeNull()
  tap('撤销')
  choose()
  tap('放弃建议')
  expect(offers()).toBeNull()
  tap('撤销')
  expect(offers()).toBeTruthy()
  tap('重做')
  await act(async () => { tap('保存部位互动') })
  expect(save.mock.lastCall![0]!.hotspots).toHaveLength(1)
  expect(save.mock.lastCall![0]!.interactions.rules).toBeUndefined()
})

it('ties offers to their mark, respects disabled gestures and clears a pending review on owner change', () => {
  const muted = { ...pack, interactions: { rules: [{ ...previous, line: undefined, disabled: true }] } }
  const ui = render(<PartStudio {...props} pack={muted} />)
  choose()
  tap('清空标注')
  expect(offers()).toBeNull()
  tap('撤销')
  tap('复核建议')
  expect(button('追加到规则草稿').disabled).toBe(true)
  fireEvent.change(field('建议响应手势'), { target: { value: 'double' } })
  expect(button('追加到规则草稿').disabled).toBe(false)
  ui.rerender(<PartStudio {...props} pet={{ ...pet, id: pet.id + '-other' }} />)
  expect(offers()).toBeNull()
  expect(screen.queryByText('追加到规则草稿')).toBeNull()
  expect(dirty).toHaveBeenLastCalledWith(false)
  expect(save).not.toHaveBeenCalled()
})
