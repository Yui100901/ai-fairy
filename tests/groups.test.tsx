// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { Workbench } from '../src/App'
import type { Desktop } from '../src/desktop'
import type { PetId } from '../src/preview/model'
import { defaults, type Group, type ProfileApi, type Snapshot } from '../src/profiles/model'

afterEach(cleanup)

function snapshot(mode: Group['mode'], copies: number[], original = 1, second = 1): Snapshot {
  const next = defaults()
  next.pets[0]!.scale = original
  next.pets[1]!.scale = second
  next.groups = { codex: { mode, copies } }
  return next
}

async function setup(initial = defaults(), open: PetId[] = []) {
  const visible = new Set(open)
  const profiles = {
    list: vi.fn(async () => initial), visual: vi.fn(), update: vi.fn(), recover: vi.fn(),
    updateGroup: vi.fn<NonNullable<ProfileApi['updateGroup']>>(),
    watch: vi.fn(async () => vi.fn()),
  }
  const host = {
    profiles, list: vi.fn(async () => [...visible]), watch: vi.fn(async () => vi.fn()),
    show: vi.fn(async (id: PetId, show: boolean) => { if (show) visible.add(id); else visible.delete(id) }),
    hideAll: vi.fn(async () => visible.clear()), drag: vi.fn(),
    chat: { send: vi.fn(), reset: vi.fn(), cancel: vi.fn() },
  } satisfies Desktop
  render(<Workbench host={host} />)
  const toggle = screen.getByText('复制与大小') as HTMLButtonElement
  await waitFor(() => expect(toggle.disabled).toBe(false))
  fireEvent.click(toggle)
  const panel = within(screen.getByRole('region', { name: '复制与大小' }))
  const change = (name: string, value: string) => fireEvent.change(panel.getByLabelText(name), { target: { value } })
  const click = async (name: string) => act(async () => { fireEvent.click(screen.getByText(name)) })
  return { host, panel, change, click, save: profiles.updateGroup }
}

it('checks both count bounds without summoning large groups and does not open a window after a failed edit', async () => {
  const { panel, save, host, click, change } = await setup()
  const summon = panel.getByText('召唤这组') as HTMLButtonElement
  for (const value of ['', '0', '1.5', '65']) {
    change('总数（含原件）', value)
    expect(summon.disabled).toBe(true)
    expect(panel.getByRole('alert').textContent).toContain('1 至 64')
  }
  change('总数（含原件）', '64')
  expect(summon.disabled).toBe(false)
  expect(save).not.toHaveBeenCalled()
  change('总数（含原件）', '2')
  save.mockRejectedValueOnce(new Error('stale'))
  await click('召唤这组')
  expect(panel.getByRole('alert').textContent).toContain('未能修改')
  expect(host.show).not.toHaveBeenCalled()
  expect(summon.disabled).toBe(false)
})

it('composes, changes mode, hides all and resummons the same group without duplicating any bindings', async () => {
  const { panel, host, save, click, change } = await setup(defaults(), ['antigravity'])
  const next = snapshot('sync', [1])
  next.pets[0]!.revision = 4
  save.mockResolvedValueOnce(next).mockResolvedValueOnce(snapshot('free', [1]))
  change('总数（含原件）', '2')
  await click('召唤这组')
  expect(save).toHaveBeenCalledWith('codex', 0, { type: 'compose', count: 2, mode: 'sync' })
  expect(panel.getByText(/桌面上 · 2 只 · 同步动作/)).toBeTruthy()
  change('活动模式', 'free')
  await click('更新这组')
  expect(save).toHaveBeenLastCalledWith('codex', 4, { type: 'compose', count: 2, mode: 'free' })
  expect(host.show).toHaveBeenCalledExactlyOnceWith('codex', true)
  await click('收回所有')
  expect(host.hideAll).toHaveBeenCalledOnce()
  expect(panel.getByText(/已收起 · 2 只 · 自由活动/)).toBeTruthy()
  expect(screen.getByText('召唤 2 只')).toBeTruthy()
  await click('召唤这组')
  expect(host.show.mock.calls).toEqual([['codex', true], ['codex', true]])
  expect(save).toHaveBeenCalledTimes(2)
  expect(screen.getAllByRole('article')).toHaveLength(2)
  expect(host.profiles.update).not.toHaveBeenCalled()
  expect(host.chat.send).not.toHaveBeenCalled()
  expect(host.chat.reset).not.toHaveBeenCalled()
})

it('targets originals, numbered copies, the whole group and all enabled pets, then cancels only the selected copies', async () => {
  const { panel, save, host, change, click } = await setup(snapshot('sync', [1]), ['codex', 'antigravity'])
  const slider = panel.getByLabelText('精灵大小') as HTMLInputElement
  expect([slider.min, slider.max, slider.step]).toEqual(['75', '150', '5'])
  for (const [target, percent, result] of [
    [1, 75, snapshot('sync', [0.75])],
    [0, 150, snapshot('sync', [0.75], 1.5)],
    ['group', 110, snapshot('sync', [1.1], 1.1)],
    ['all', 95, snapshot('sync', [0.95], 0.95, 0.95)],
  ] as const) {
    save.mockResolvedValueOnce(result)
    change('调节范围', String(target))
    change('精灵大小', String(percent))
    await click('应用大小')
    expect(save).toHaveBeenLastCalledWith('codex', 0, { type: 'scale', target, percent })
    expect(slider.value).toBe(String(percent))
    if (target === 0) {
      change('调节范围', '1')
      expect(slider.value).toBe('75')
    }
  }
  change('选择精灵', 'antigravity')
  expect((panel.getByLabelText('精灵大小') as HTMLInputElement).value).toBe('95')
  expect((panel.getByText('取消复制') as HTMLButtonElement).disabled).toBe(true)
  change('选择精灵', 'codex')
  change('调节范围', '1')
  save.mockResolvedValueOnce(snapshot('sync', [], 0.95, 0.95))
  await click('取消复制')
  expect(save).toHaveBeenLastCalledWith('codex', 0, { type: 'compose', count: 1, mode: 'sync' })
  expect(panel.queryByText('副本 1')).toBeNull()
  expect((panel.getByLabelText('调节范围') as HTMLSelectElement).value).toBe('0')
  expect(screen.getAllByText('从桌面收起')).toHaveLength(2)
  expect(host.show).not.toHaveBeenCalled()
  expect(host.hideAll).not.toHaveBeenCalled()
})

it('blocks conflicting actions while saving and restores the actual size after a failed write', async () => {
  const { panel, save, host, change } = await setup(snapshot('free', [1.2]), ['codex'])
  let reject!: (error: Error) => void
  save.mockReturnValueOnce(new Promise<Snapshot>((_, fail) => { reject = fail }))
  change('调节范围', '1')
  change('精灵大小', '145')
  fireEvent.click(panel.getByText('应用大小'))
  for (const name of ['取消复制', '应用大小', '收回所有', '收起 2 只']) {
    expect(screen.getByText(name).matches(':disabled')).toBe(true)
  }
  await act(async () => reject(new Error('unwritable')))
  expect(panel.getByRole('alert').textContent).toContain('未能保存大小')
  expect((panel.getByLabelText('精灵大小') as HTMLInputElement).value).toBe('120')
  expect(host.profiles.list).toHaveBeenCalledTimes(2)
  expect(save).toHaveBeenCalledOnce()
})
