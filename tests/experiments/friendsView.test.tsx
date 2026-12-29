// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { Friends } from './Friends'

afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals() })

it('requires explicit invitation and confirmation, then supports revocation and member removal during a turn', async () => {
  vi.useFakeTimers()
  const network = vi.fn()
  vi.stubGlobal('fetch', network)
  render(<Friends />)
  const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement
  const click = (name: string) => fireEvent.click(button(name))
  expect(screen.queryByText('开始对话')).toBeNull()
  click('邀请两位')
  click('传纸团')
  click('重放上次事件')
  expect(screen.getByText('本地互动 · 友谊 1')).toBeTruthy()
  fireEvent.change(screen.getByLabelText('可见对象'), { target: { value: 'codex' } })
  click('核对分享')
  expect(button('开始对话').disabled).toBe(true)
  expect(screen.getByText(/小白 → 模拟服务 A/)).toBeTruthy()
  click('确认分享范围')
  click('开始对话')
  await act(async () => { await vi.advanceTimersByTimeAsync(905) })
  expect(screen.getByText(/第 1 轮 · 小白（A）/)).toBeTruthy()
  click('撤销分享')
  await act(async () => { await vi.advanceTimersByTimeAsync(4000) })
  expect(screen.queryByText(/第 1 轮/)).toBeNull()
  expect(screen.getByRole('status').textContent).toContain('已撤销')
  click('开始对话')
  click('移除星星')
  expect(vi.getTimerCount()).toBe(0)
  expect(screen.queryByText('开始对话')).toBeNull()
  expect(network).not.toHaveBeenCalled()
})
