// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { defaults } from '../../profiles/model'
import { AffinitySettings } from './AffinitySettings'
import type { Policy, View } from './client'

const { invoke, listen, isTauri } = vi.hoisted(() => ({ invoke: vi.fn(), listen: vi.fn(), isTauri: vi.fn() }))
vi.mock('@tauri-apps/api/core', async importOriginal => ({
  ...await importOriginal<typeof import('@tauri-apps/api/core')>(), isTauri, invoke,
}))
vi.mock('@tauri-apps/api/event', () => ({ listen }))
const [owner, other] = defaults().pets
const policy: Policy = { enabled: false, cap: 100, dailyCap: 10, cooldownSeconds: 60, decayDays: 7 }
const initial: View = { revision: 0, policy, score: 0, earnedToday: 0, cooldownRemaining: 0 }
const existing: View = { ...initial, revision: 3, policy: { ...policy, enabled: true }, score: 12, earnedToday: 2 }

let notify: (event: { payload: string }) => void
const unsubscribe = vi.fn()
const click = (label: string | RegExp) => fireEvent.click(screen.getByText(label))
const input = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })

beforeEach(() => {
  isTauri.mockReturnValue(true)
  listen.mockImplementation(async (_name, cb) => { notify = cb; return unsubscribe })
  invoke.mockResolvedValue(initial)
})
afterEach(() => {
  cleanup()
  vi.resetAllMocks()
})

it('is house-only and never enables recording merely by opening settings', async () => {
  isTauri.mockReturnValue(false)
  const view = render(<AffinitySettings pet={owner!} />)
  expect(view.container.textContent).toBe('')
  expect(invoke).not.toHaveBeenCalled()
  isTauri.mockReturnValue(true)
  view.rerender(<AffinitySettings pet={owner!} />)
  await screen.findByText(/关闭时保留已有分数/)
  expect(invoke.mock.calls).toEqual([['read_touch_affinity', { petId: owner!.id }]])
  expect(screen.queryByText('清除好感度')).toBeNull()
})

it('validates before explicitly saving only local policy fields against the original revision', async () => {
  const onDirty = vi.fn()
  const onBusy = vi.fn()
  render(<AffinitySettings pet={owner!} onDirty={onDirty} onBusy={onBusy} />)
  await screen.findByText(/关闭时保留/)
  click(/记录我和这只精灵/)
  expect(onDirty).toHaveBeenLastCalledWith(true)
  input('冷却秒数', '0')
  const save = screen.getByText('保存好感度设置')
  expect(save.hasAttribute('disabled')).toBe(true)
  input('冷却秒数', '3')
  input('每日最多增加', '2.5')
  expect(save.hasAttribute('disabled')).toBe(true)
  input('每日最多增加', '4')
  input('每隔几天减少一点', '0')
  input('好感度上限', '999')
  const next = { enabled: true, cooldownSeconds: 3, dailyCap: 4, decayDays: 0, cap: 999 }
  expect(invoke).toHaveBeenCalledTimes(1)
  let finishSave!: (view: View) => void
  invoke.mockImplementationOnce(() => new Promise<View>(resolve => { finishSave = resolve }))
  fireEvent.click(save)
  expect(onBusy).toHaveBeenLastCalledWith(true)
  expect(onDirty).toHaveBeenLastCalledWith(true)
  expect(screen.queryByText(/已保存本只/)).toBeNull()
  await act(async () => { finishSave({ ...initial, revision: 1, policy: next }) })
  expect(screen.getByRole('status').textContent).toMatch(/已保存本只/)
  expect(onDirty).toHaveBeenLastCalledWith(false)
  expect(onBusy).toHaveBeenLastCalledWith(false)
  expect(invoke).toHaveBeenCalledTimes(2)
  expect(invoke).toHaveBeenLastCalledWith('configure_touch_affinity', {
    petId: owner!.id, revision: 0, policy: next,
  })
})

it('updates only this original and preserves pending edits across score receipts', async () => {
  invoke.mockResolvedValue(existing)
  const view = render(<AffinitySettings pet={owner!} />)
  await screen.findByText(/当前 12/)
  input('冷却秒数', '30')
  act(() => notify({ payload: other!.id }))
  expect(invoke).toHaveBeenCalledTimes(1)
  invoke.mockResolvedValueOnce({ ...existing, score: 13, cooldownRemaining: 60 })
  act(() => notify({ payload: owner!.id }))
  await screen.findByText(/当前 13.*冷却 60 秒/)
  expect((screen.getByLabelText('冷却秒数') as HTMLInputElement).value).toBe('30')
  invoke.mockResolvedValueOnce({ ...existing, revision: 4 })
  click('刷新好感度')
  await screen.findByText(/设置已更新/)
  expect(screen.getByText('保存好感度设置').hasAttribute('disabled')).toBe(true)
  click('放弃修改')
  expect((screen.getByLabelText('冷却秒数') as HTMLInputElement).value).toBe('60')
  view.unmount()
  expect(unsubscribe).toHaveBeenCalledTimes(1)
})

it('clears with an explicit fresh confirmation, independent of enabling or disabling', async () => {
  invoke.mockResolvedValue(existing)
  render(<AffinitySettings pet={owner!} />)
  await screen.findByText(/当前 12/)
  click('清除好感度')
  click('取消清除')
  expect(invoke).toHaveBeenCalledTimes(1)
  click('清除好感度')
  act(() => notify({ payload: owner!.id }))
  await waitFor(() => expect(screen.queryByText('确认清除本只记录')).toBeNull())
  click('清除好感度')
  invoke.mockResolvedValueOnce({ ...initial, policy: existing.policy, revision: 4 })
  click('确认清除本只记录')
  await screen.findByText(/已清除本只好感度/)
  expect(invoke).toHaveBeenLastCalledWith('clear_touch_affinity', { petId: owner!.id, revision: 3 })
  expect((screen.getByLabelText(/记录我和这只精灵/) as HTMLInputElement).checked).toBe(true)
})

it('drops a stale read after switching the original and handles unavailable storage', async () => {
  let resolve!: (view: View) => void
  invoke.mockImplementationOnce(() => new Promise(done => { resolve = done }))
  const view = render(<AffinitySettings pet={owner!} />)
  invoke.mockRejectedValueOnce('storage')
  view.rerender(<AffinitySettings pet={other!} />)
  await screen.findByText(/本机好感度记录暂不可用/)
  click('刷新好感度')
  await screen.findByText(/当前 0/)
  await act(async () => { resolve(existing) })
  expect(screen.queryByText(/当前 12/)).toBeNull()
  expect(invoke).toHaveBeenLastCalledWith('read_touch_affinity', { petId: other!.id })
})
