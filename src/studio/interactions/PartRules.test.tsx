// @vitest-environment jsdom
import { useState } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { Interactions, PartRule } from '../../appearance/partBindings'
import { PartRules, type PartRulesProps } from './PartRules'

const tap: PartRule = { id: 'tap', partId: 'ear-left', gesture: 'tap', action: 'core:touched', line: '嗯？' }
const hold: PartRule = { id: 'hold', partId: 'ear-left', gesture: 'hold', emotion: 'curiosity' }
const pack: Interactions = { rules: [tap, { ...tap, id: 'tap2', stage: 'clingy', line: '嘿嘿' }] }
const change = vi.fn(), pending = vi.fn()
afterEach(() => { cleanup(); vi.clearAllMocks() })

function Host({ value: initial = {}, ...props }: Partial<PartRulesProps>) {
  const [value, setValue] = useState(initial)
  return <PartRules value={value} author={pack} partIds={['ear-left']}
    actions={[{ id: 'custom:ear', name: '抖耳' }]} lines={[{ id: 'ear', name: '耳朵短句' }]}
    onPendingChange={pending} onChange={next => { setValue(next); change(next) }} {...props} />
}

const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement
const click = (name: string) => fireEvent.click(button(name))
const field = (name: string) => screen.getByLabelText(name) as HTMLInputElement
const set = (name: string, value: string) => fireEvent.change(field(name), { target: { value } })
const saved = () => change.mock.lastCall![0] as Interactions

it('copies one group for editing, supports alternatives, and restores author behavior without changing other data', () => {
  const existing: Interactions = { zones: { first: 'ear-left' }, spatial: [], rules: [hold] }
  render(<Host value={existing} />)
  expect(screen.getByText('当前来源 · 形象作者')).toBeTruthy()
  expect(field('本组设置').value).toBe('author')
  set('本组设置', 'custom')
  expect(pending).toHaveBeenLastCalledWith(true)
  expect(field('响应手势').disabled).toBe(true)
  expect(screen.getByText(/覆盖作者.*2 条规则/)).toBeTruthy()
  expect(field('自写短句').value).toBe('嗯？')
  set('反馈动作', 'custom:ear')
  set('台词来源', 'ear')
  expect(screen.queryByLabelText('自写短句')).toBeNull()
  set('反馈情绪', 'joy')
  fireEvent.click(screen.getByText('触发条件与顺序'))
  set('触摸阶段', 'soothed')
  set('当前情绪', 'affection')
  set('权重', '300')
  set('优先级', '31')
  set('冷却（毫秒）', '520')
  expect(change).not.toHaveBeenCalled()
  click('应用本组')
  expect(pending).toHaveBeenLastCalledWith(false)
  expect(saved().rules).toHaveLength(3)
  expect(saved().rules?.[1]).toMatchObject({ partId: 'ear-left', gesture: 'tap', action: 'custom:ear', lineId: 'ear',
    emotion: 'joy', stage: 'soothed', whenEmotion: 'affection', priority: 31, weight: 300, cooldownMs: 520 })
  expect(saved().rules?.[1]?.line).toBeUndefined()
  expect(saved().rules?.[2]?.line).toBe('嘿嘿')
  expect(saved().rules?.[1]?.id).not.toBe('tap')
  expect(pack.rules?.[0]).toBe(tap)
  expect(tap.line).toBe('嗯？')
  set('本组设置', 'disabled')
  click('应用本组')
  expect(saved().rules).toEqual([hold, { id: expect.any(String), partId: 'ear-left', gesture: 'tap', disabled: true }])
  expect(screen.getByText(/不会通过父级/)).toBeTruthy()
  set('本组设置', 'author')
  click('应用本组')
  expect(saved()).toEqual(existing)
})

it('keeps invalid alternatives local, reports stale actions and allows a text-only rule', () => {
  render(<Host author={{ rules: [{ ...tap, action: 'custom:gone' }] }} />)
  expect(screen.getByRole('alert').textContent).toContain('缺少动作')
  set('本组设置', 'custom')
  expect(button('应用本组').disabled).toBe(true)
  set('反馈动作', '')
  set('自写短句', '碰到了')
  click('新增条目')
  expect(button('应用本组').disabled).toBe(true)
  expect(screen.getByText(/第 2 条 · 请至少/)).toBeTruthy()
  set('台词来源', 'ear')
  expect(button('应用本组').disabled).toBe(false)
  click('删除条目')
  click('应用本组')
  expect(saved().rules).toHaveLength(1)
  expect(saved().rules?.[0]).toMatchObject({ line: '碰到了' })
  expect(saved().rules?.[0]?.action).toBeUndefined()
})

it('manages paired custom parts atomically with same-base parents and clearly marks unbound parts', () => {
  render(<Host />)
  click('管理部位')
  set('编号', 'head')
  set('名称', '左发带')
  click('应用部位')
  expect(screen.getByRole('alert').textContent).toContain('标准部位')
  set('编号', 'ribbon-l')
  set('基础分类', 'head')
  set('父级部位', 'ear-left')
  set('配对部位', ':new')
  set('另一侧编号', 'ribbon-r')
  set('另一侧名称', '右发带')
  expect(change).not.toHaveBeenCalled()
  click('应用部位')
  expect(saved().parts).toEqual([
    { id: 'ribbon-l', name: '左发带', base: 'head', parent: 'ear-left', opposite: 'ribbon-r' },
    { id: 'ribbon-r', name: '右发带', base: 'head', opposite: 'ribbon-l' },
  ])
  expect(field('互动部位').value).toBe('ribbon-l')
  expect(screen.getByText('当前来源 · 形象作者 · 父级 左耳')).toBeTruthy()
  expect(screen.getByText(/未找到此部位的直接标定/)).toBeTruthy()
  click('管理部位')
  click('移除部位定义')
  expect(saved().parts).toEqual([{ id: 'ribbon-r', name: '右发带', base: 'head' }])
})

it('prevents removing a definition still referenced in the live region list, rules or hierarchy', () => {
  const data: Interactions = {
    parts: [{ id: 'rabbit', name: '兔绒', base: 'body' },
      { id: 'tip', name: '绒毛尖', base: 'body', parent: 'rabbit' }],
    rules: [{ ...tap, partId: 'rabbit' }],
  }
  render(<Host value={data} partIds={['rabbit']} />)
  click('管理部位')
  expect(screen.getByText(/区域绑定、反馈规则、子部位「绒毛尖」/)).toBeTruthy()
  expect(button('移除部位定义').disabled).toBe(true)
  click('移除部位定义')
  expect(change).not.toHaveBeenCalled()
  set('名称', '肩头兔绒')
  click('应用部位')
  expect(saved().parts?.[0]?.name).toBe('肩头兔绒')
  expect(saved().rules).toBe(data.rules)
})

it('rechecks active bindings while the manager is open and releases a part after the last reference is removed', () => {
  const data: Interactions = { parts: [{ id: 'rabbit', name: '兔绒', base: 'body' }] }
  const editor = (partIds: string[]) => <Host value={data} partIds={partIds} />
  const view = render(editor(['rabbit']))
  click('管理部位')
  expect(button('移除部位定义').disabled).toBe(true)
  view.rerender(editor([]))
  expect(button('移除部位定义').disabled).toBe(false)
  click('移除部位定义')
  expect(saved()).toEqual({})
})

it('resets an author part by ID and never edits a registered part or parent draft silently', () => {
  const source: Interactions = { parts: [{ id: 'rabbit', name: '兔绒', base: 'body' }] }
  render(<Host author={source} partIds={['rabbit']} />)
  click('管理部位')
  expect(field('编号').disabled).toBe(true)
  expect(screen.getByText(/同编号修改会覆盖/)).toBeTruthy()
  set('名称', '绒毛')
  click('应用部位')
  expect(saved().parts?.[0]?.name).toBe('绒毛')
  click('管理部位')
  click('恢复作者部位')
  expect(saved().parts).toBeUndefined()
  expect(source.parts?.[0]?.name).toBe('兔绒')
})

it('stages a conditional block, omits every response and protects read-only settings', () => {
  const view = render(<Host value={{ rules: [hold] }} />)
  set('响应手势', 'hold')
  fireEvent.click(screen.getByText('触发条件与顺序'))
  set('触摸阶段', 'angry')
  fireEvent.click(field('命中此条时禁用反馈'))
  click('应用本组')
  expect(saved().rules).toEqual([{ id: 'hold', partId: 'ear-left', gesture: 'hold', stage: 'angry', disabled: true }])
  view.rerender(<Host disabled />)
  expect(button('管理部位').disabled).toBe(true)
  expect(field('本组设置').disabled).toBe(true)
  expect(field('触摸阶段').closest('fieldset')?.disabled).toBe(true)
})

it('drops stale edits on parent restore and removes a group only after confirmation', () => {
  const editor = (value: Interactions) => <PartRules partIds={['ear-left']} value={value} onChange={change} />
  const view = render(editor({ rules: [tap] }))
  set('自写短句', '尚未保存')
  view.rerender(editor({ rules: [{ ...tap, line: '新草稿' }] }))
  expect(field('自写短句').value).toBe('新草稿')
  set('本组设置', 'author')
  click('放弃本组改动')
  expect(change).not.toHaveBeenCalled()
  set('本组设置', 'author')
  click('应用本组')
  expect(saved()).toEqual({})
})
