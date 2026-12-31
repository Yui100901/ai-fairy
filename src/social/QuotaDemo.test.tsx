// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { QuotaDemo } from './QuotaDemo'

afterEach(cleanup)

it('replays a single contact, shows why support is rejected and never submits the settings form', () => {
  const submit = vi.fn((event: React.FormEvent) => event.preventDefault())
  const { container } = render(<form onSubmit={submit}><QuotaDemo /></form>)
  const select = screen.getByLabelText('模拟条件')
  const choose = (value: string) => fireEvent.change(select, { target: { value } })
  const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
  const sample = () => container.querySelector<HTMLElement>('.quota-sample')!
  fireEvent.click(screen.getByText('固定额度条 · 静音预演'))
  expect(sample().textContent).toContain('余 0%')
  press('轻敲')
  const first = sample()
  expect(first.dataset.step).toBe('轻敲')
  press('轻敲')
  expect(sample()).not.toBe(first)
  press('从下撞击')
  expect(screen.getByText(/反弹一次/)).toBeTruthy()
  press('擦边')
  expect(screen.getByText(/身体中心/)).toBeTruthy()
  choose('上方空间不足')
  expect(screen.getByText(/放不下整个窗口/)).toBeTruthy()
  expect(sample().dataset.step).toBe('擦边')
  for (const reason of ['未开启重力', '无法定位或点透', '固定位置或减动']) {
    choose(reason)
    press('轻敲')
    expect(sample().dataset.step).toBe('悬停')
    expect(screen.getByText(/只在悬停时显示摘要/)).toBeTruthy()
  }
  choose('读数已过期')
  press('落在上面')
  expect(sample().textContent).toBe('')
  expect(screen.getByText(/没有有效读数/)).toBeTruthy()
  choose('可以固定')
  expect(sample().dataset.step).toBe('落在上面')
  expect(sample().textContent).toContain('余 0%')
  press('撤销授权')
  expect(sample().textContent).toBe('')
  expect(submit).not.toHaveBeenCalled()
})
