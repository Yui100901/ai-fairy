// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { Interactions, PartRule } from '../../appearance/partBindings'
import { defaults, type Profile } from '../../profiles/model'
import type { Pack } from '../../wardrobe/Preview'
import { ReusePartRules, type ReusePartRulesProps } from './ReusePartRules'

const ear: PartRule = { id: 'ear', partId: 'ear-left', gesture: 'tap', action: 'core:happy', line: '左耳！',
  stage: 'head', whenEmotion: 'joy', priority: 0, weight: 3, cooldownMs: 900, emotion: 'curiosity' }
const hold: PartRule = { id: 'ear-hold', partId: 'ear-left', gesture: 'hold', disabled: true }
const pack: Pack = {
  packId: 'target', displayName: '当前形象', attribution: '', bytes: 128, actions: [], counts: {},
  warnings: [], regions: [], kinds: [], hasAudio: false, hasPoster: false,
}
const value: Interactions = {
  zones: { mySpot: 'ear-right' },
  spatial: [{ id: 'left', target: 'node:LeftEar', partId: 'ear-left', priority: 3, base: 'head', accepts: ['touch'] }],
  rules: [{ ...hold, id: 'ear' }, { ...ear, id: 'old', line: '待替换' }],
}
const onChange = vi.fn<(next: Interactions) => void>(), onPendingChange = vi.fn()
afterEach(() => { cleanup(); vi.clearAllMocks() })

function editor(source: Interactions, overrides: Partial<ReusePartRulesProps> = {}) {
  const pet: Profile = { ...defaults().pets[0]!, packId: pack.packId, revision: 6, partDesigns: {
    target: { packId: 'target', interactions: value },
    wrong: { packId: 'stale', interactions: source },
    empty: { packId: 'empty', interactions: { zones: { privateSpot: 'head' } } },
    former: { packId: 'former', interactions: source, notes: { secret: { source: 'ai', locked: true } } },
  } }
  return <ReusePartRules pet={pet} pack={pack} value={value} onChange={onChange}
    onPendingChange={onPendingChange} packNames={new Map([['former', '原立绘']])} {...overrides} />
}
const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement
const click = (name: string) => fireEvent.click(button(name))
const field = (name: string) => screen.getByLabelText(name) as HTMLSelectElement
const set = (name: string, next: string) => fireEvent.change(field(name), { target: { value: next } })
function open(key = 'ear-left:tap') {
  click('从其他形象复用规则')
  set('来源形象', 'former')
  set('来源反馈组', key)
}

it('applies only a confirmed group as one reversible draft change, with fresh IDs and destination geometry', () => {
  const row = { ...ear, secret: 'not transferable' }
  const blocked: PartRule = { ...hold, gesture: 'tap', stage: 'clingy', id: 'part-rule-1' }
  const source: Interactions = { zones: { privateSpot: 'ear-left' }, rules: [row, hold, blocked] }
  const original = JSON.stringify(source)
  render(editor(source))
  open()
  expect(onPendingChange).toHaveBeenLastCalledWith(true)
  expect([...field('来源形象').options].map(o => o.value)).toEqual(['', 'former'])
  expect(field('来源形象').textContent).toContain('原立绘')
  expect([...field('来源反馈组').options].map(o => o.value)).toEqual(['', 'ear-left:tap', 'ear-left:hold'])
  expect(screen.getByText(/重名.*ear → part-rule-2/)).toBeTruthy()
  expect(screen.getByText(/将替换本只.*1 条规则/)).toBeTruthy()
  fireEvent.click(screen.getByText('对照当前反馈'))
  expect(screen.getByText(/待替换/)).toBeTruthy()
  expect(onChange).not.toHaveBeenCalled()
  click('确认替换并加入草稿')
  expect(onChange).toHaveBeenCalledExactlyOnceWith({ ...value, rules: [
    value.rules![0], { ...ear, id: 'part-rule-2' }, blocked,
  ] })
  expect(onChange.mock.calls[0]![0].spatial).toBe(value.spatial)
  expect(JSON.stringify(source)).toBe(original)
  expect(onPendingChange).toHaveBeenLastCalledWith(false)
})

it('requires explicit relinking of missing assets and identical local names, even if their IDs match', () => {
  const source: Interactions = { rules: [
    { ...ear, action: 'fox:gone' },
    { ...ear, id: 'same', action: 'fox:blink', line: undefined, lineId: 'ear-line' },
  ] }
  const actions = [{ id: 'fox:blink', name: '轻眨' }], lines = [{ id: 'ear-line', name: '新台词' }]
  const { rerender } = render(editor(source, { actions, lines, value: {} }))
  open()
  expect(screen.getByText(/当前形象缺少此动作/)).toBeTruthy()
  expect(screen.getByText(/同编号动作/)).toBeTruthy()
  expect(screen.getByText(/同编号台词/)).toBeTruthy()
  expect(screen.getByText(/尚未直接标定/)).toBeTruthy()
  set('替换动作 fox:gone', 'core:touched')
  set('替换动作 fox:blink', 'fox:blink')
  expect(button('确认加入草稿').disabled).toBe(true)
  set('替换台词 ear-line', 'ear-line')
  expect(button('确认加入草稿').disabled).toBe(false)
  rerender(editor(source, { actions, lines: [{ id: 'ear-line', name: '另一套台词' }], value: {} }))
  expect(button('确认加入草稿').disabled).toBe(true)
  set('替换动作 fox:gone', 'core:touched')
  set('替换动作 fox:blink', 'fox:blink')
  set('替换台词 ear-line', 'ear-line')
  click('确认加入草稿')
  const rows = onChange.mock.calls[0]![0].rules!
  expect(rows[0]).toEqual({ ...ear, action: 'core:touched' })
  expect(rows[1]).toMatchObject({ id: 'same', action: 'fox:blink', lineId: 'ear-line' })
  expect(rows[1]).not.toHaveProperty('line')
})

it('offers explicit same-base remapping of custom parts and local text in place of a missing recording', () => {
  const source: Interactions = {
    parts: [{ id: 'pin', name: '发卡', base: 'head' }],
    rules: [{ id: 'pin-line', partId: 'pin', gesture: 'stroke', lineId: 'missing' }],
  }
  const author: Interactions = {
    parts: [{ id: 'pin', name: '徽章', base: 'body' }, { id: 'hair', name: '发梢', base: 'head' }],
    rules: [{ id: 'pin-line', partId: 'hair', gesture: 'stroke', disabled: true }],
  }
  render(editor(source, { pack: { ...pack, interactions: author }, value: {} }))
  open('pin:stroke')
  expect(screen.getByText(/头身分类不同/)).toBeTruthy()
  expect([...field('当前形象的部位').options].map(o => o.value)).not.toContain('pin')
  set('当前形象的部位', 'hair')
  set('替换台词 missing', '')
  expect(screen.getByText(/请至少设置/)).toBeTruthy()
  set('替换台词 missing', '@write')
  expect(button('确认替换并加入草稿').disabled).toBe(true)
  set('自写短句 missing', '别弄乱发梢哦。')
  expect(screen.getByText(/将覆盖作者/)).toBeTruthy()
  click('确认替换并加入草稿')
  expect(onChange).toHaveBeenCalledExactlyOnceWith({ rules: [
    { id: 'pin-line', partId: 'hair', gesture: 'stroke', line: '别弄乱发梢哦。' },
  ] })
})

it('keeps inline text after removing a foreign action and requires confirmation even for the same custom ID', () => {
  const pin = { id: 'pin', name: '发卡', base: 'head' as const }
  const source: Interactions = { parts: [pin], rules: [
    { id: 'hair', partId: 'pin', gesture: 'tap', action: 'fox:gone', line: '小心发卡。' },
  ] }
  const target = { parts: [{ ...pin, name: '头饰' }] }
  render(editor(source, { value: target }))
  open('pin:tap')
  set('替换动作 fox:gone', '')
  expect(field('当前形象的部位').value).toBe('')
  expect(button('确认加入草稿').disabled).toBe(true)
  set('当前形象的部位', 'pin')
  click('确认加入草稿')
  expect(onChange).toHaveBeenCalledExactlyOnceWith({ ...target, rules: [
    { id: 'hair', partId: 'pin', gesture: 'tap', line: '小心发卡。' },
  ] })
})

it('blocks oversized tables, cancels edits and drops the old review on owner or revision changes', () => {
  const source = { rules: [ear] }
  const rules = Array.from({ length: 128 }, (_, i) => ({ ...hold, id: 'existing-' + i }))
  const { rerender } = render(editor(source, { pack: { ...pack, interactions: { rules } }, value: {} }))
  open()
  expect(screen.getByText(/超过 128 条规则/)).toBeTruthy()
  expect(button('确认加入草稿').disabled).toBe(true)
  click('取消复用')
  expect(onPendingChange).toHaveBeenLastCalledWith(false)
  open()
  const pet = { ...defaults().pets[1]!, packId: 'target', partDesigns: { former: { packId: 'former', interactions: source } } }
  rerender(editor(source, { pet }))
  expect(screen.queryByLabelText('来源形象')).toBeNull()
  expect(onPendingChange).toHaveBeenLastCalledWith(false)
  open()
  rerender(editor(source, { pet: { ...pet, revision: 3 }, disabled: true }))
  expect(button('从其他形象复用规则').disabled).toBe(true)
  rerender(editor(source, { pet: { ...pet, partDesigns: {} } }))
  expect(screen.queryByRole('button')).toBeNull()
  expect(onChange).not.toHaveBeenCalled()
})
