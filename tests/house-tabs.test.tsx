// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { Workbench } from '../src/App'

afterEach(() => { cleanup(); sessionStorage.clear() })

const tab = (name: string) => screen.getByRole('tab', { name })
const switchTo = (name: string) => fireEvent.click(tab(name))

it('shows a single panel and roves focus across available tabs without changing the launch URL', () => {
  const before = location.href
  render(<Workbench />)
  expect(screen.queryByRole('tab', { name: '通用设置' })).toBeNull()
  const current = (name: string) => {
    expect(screen.getByRole('tabpanel').id).toBe(tab(name).getAttribute('aria-controls'))
    expect(screen.getByRole('tab', { selected: true })).toBe(tab(name))
    expect(screen.getAllByRole('tab').filter(button => button.tabIndex === 0)).toEqual([tab(name)])
    expect(document.activeElement).toBe(tab(name))
  }
  tab('我的精灵').focus()
  current('我的精灵')
  for (const [key, name] of [
    ['ArrowLeft', '提醒设置'], ['ArrowRight', '我的精灵'], ['End', '提醒设置'], ['Home', '我的精灵'],
  ] as const) {
    fireEvent.keyDown(document.activeElement!, { key })
    current(name)
  }
  expect(location.href).toBe(before)
})

it('retains separate unsaved model and voice drafts and open controls while switching pages', () => {
  render(<Workbench />)
  expect(screen.queryByText('模型服务')).toBeNull()
  switchTo('对话设置')
  expect(screen.queryByRole('article')).toBeNull()
  fireEvent.click(screen.getByText('新增模拟服务'))
  const name = screen.getByRole('textbox', { name: '服务名称' }) as HTMLInputElement
  fireEvent.change(name, { target: { value: '草稿甲' } })
  switchTo('语音模型与朗读')
  expect(screen.queryByRole('textbox', { name: '服务名称' })).toBeNull()
  fireEvent.click(screen.getByText('全局朗读'))
  fireEvent.click(screen.getByLabelText('自定义语速'))
  const speed = screen.getByLabelText('语速') as HTMLInputElement
  fireEvent.change(speed, { target: { value: '0.9' } })
  switchTo('我的精灵')
  expect(within(screen.getByRole('tabpanel')).queryByText('全局朗读')).toBeNull()
  switchTo('对话设置')
  expect(screen.getByRole('textbox', { name: '服务名称' })).toBe(name)
  expect(name.value).toBe('草稿甲')
  expect(screen.queryByText('模型服务设置已保存。')).toBeNull()
  switchTo('语音模型与朗读')
  expect(screen.getByLabelText('语速')).toBe(speed)
  expect(speed.value).toBe('0.9')
  expect(screen.queryByText('语音设置已保存。')).toBeNull()
})

it('targets one pet from its card, separates text, readout and input, and keeps the language shortcut reachable', () => {
  render(<Workbench />)
  const nav = within(screen.getByRole('tablist', { name: '小屋设置' }))
  expect(nav.queryByRole('tab', { name: '语音设置' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '星星的对话与朗读' }))
  const pet = screen.getByLabelText('对话目标精灵') as HTMLSelectElement
  expect(pet.value).toBe('antigravity')
  expect(document.activeElement).toBe(tab('语言模型'))
  expect(screen.getByText(/继承默认服务 · 系统本地语音/)).toBeTruthy()
  fireEvent.keyDown(tab('语言模型'), { key: 'ArrowRight' })
  expect(document.activeElement).toBe(tab('语音模型与朗读'))
  expect(screen.getAllByRole('region', { name: '语音服务管理' })).toHaveLength(1)
  fireEvent.change(pet, { target: { value: 'codex' } })
  fireEvent.keyDown(tab('语音模型与朗读'), { key: 'End' })
  expect(document.activeElement).toBe(tab('语音输入与点名'))
  expect(screen.getByText(/语音输入需要桌面版/)).toBeTruthy()
  expect(screen.queryByRole('region', { name: '语音服务管理' })).toBeNull()
  expect(pet.value).toBe('codex')
  switchTo('我的精灵')
  switchTo('对话设置')
  expect(tab('语言模型').getAttribute('aria-selected')).toBe('true')
})
