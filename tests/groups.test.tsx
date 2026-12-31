// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Workbench } from '../src/App'
import type { Desktop } from '../src/desktop'
import type { PetId } from '../src/preview/model'
import { useGroupActivity } from '../src/pet/groupActivity'
import { defaults, type Group, type ProfileApi, type Snapshot } from '../src/profiles/model'

beforeEach(() => {
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) { this.open = true },
    close(this: HTMLDialogElement) { this.open = false },
  })
})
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
    list: vi.fn(async () => initial), visual: vi.fn(), update: vi.fn<ProfileApi['update']>(), recover: vi.fn(),
    updateGroup: vi.fn<NonNullable<ProfileApi['updateGroup']>>(),
    watch: vi.fn(async () => vi.fn()),
  }
  const host = {
    profiles, list: vi.fn(async () => [...visible]), watch: vi.fn(async () => vi.fn()),
    show: vi.fn(async (id: PetId, show: boolean) => { if (show) visible.add(id); else visible.delete(id) }),
    hideAll: vi.fn(async () => visible.clear()), drag: vi.fn(),
    chat: { send: vi.fn(), reset: vi.fn(), cancel: vi.fn() },
  } satisfies Desktop
  await act(async () => { render(<Workbench host={host} />) })
  expect(screen.queryByText('复制与大小')).toBeNull()
  expect(screen.queryByLabelText('精灵大小')).toBeNull()
  const panel = within(screen.getByRole('region', { name: '小白的分身' }))
  const change = (name: string, value: string) => fireEvent.change(panel.getByLabelText(name), { target: { value } })
  const click = async (name: string) => act(async () => { fireEvent.click(panel.queryByText(name) ?? screen.getByText(name)) })
  return { host, panel, change, click, save: profiles.updateGroup }
}

it('has no independent timer or random draw for copies and retires every pending action when the group changes', () => {
  vi.useFakeTimers()
  const random = vi.spyOn(Math, 'random').mockReturnValue(0)
  const ui = renderHook(({ free, owner }) => {
    const group = useGroupActivity(3, free, owner)
    return group
  }, { initialProps: { free: false, owner: 'original', paused: false } })
  try {
    random.mockClear()
    act(() => vi.advanceTimersByTime(5000))
    expect(random).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
    act(()=>ui.result.current.play('ball',0,true))
    expect(new Set(ui.result.current.plays).size).toBe(1)
    expect(ui.result.current.plays[0]).toMatchObject({ kind: 'ball', automatic: true })

    ui.rerender({ free: true, owner: 'free', paused: false })
    act(() => vi.advanceTimersByTime(4900))
    act(() => {
      ui.result.current.play('ball', 0,true)
      ui.result.current.play('sleep', 1)
      ui.result.current.play('heart', 2)
      vi.advanceTimersByTime(100)
    })
    expect(ui.result.current.plays.map(p => p.kind)).toEqual(['ball', 'sleep', 'heart'])
    ui.rerender({ free: true, owner: 'new-look', paused: true })
    random.mockClear()
    act(() => vi.advanceTimersByTime(20_000))
    expect(ui.result.current.plays.map(p => p.kind)).toEqual(['idle', 'idle', 'idle'])
    expect(random).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  } finally {
    ui.unmount()
    random.mockRestore()
    vi.useRealTimers()
  }
})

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

function sizes(pet = '小白') {
  fireEvent.click(screen.getByRole('button', { name: '设置' + pet }))
  const form = within(screen.getByRole('dialog', { name: '精灵设置' }))
  const basic = within(form.getByRole('tabpanel', { name: '基础设置' }))
  const slider = basic.getByLabelText('精灵大小') as HTMLInputElement
  const scope = basic.getByLabelText('调节范围')
  const select = (value: number | string) => fireEvent.change(scope, { target: { value: String(value) } })
  const set = (value: number) => fireEvent.change(slider, { target: { value: String(value) } })
  const save = () => fireEvent.click(form.getByRole('button', { name: '保存' }))
  const close = () => fireEvent.click(form.getByRole('button', { name: '关闭设置' }))
  return { slider, select, set, form, save, close }
}

it('saves each size scope in settings and cancels only the copies on the chosen card', async () => {
  const { panel, save, host, click } = await setup(snapshot('sync', [1]), ['codex', 'antigravity'])
  const update = host.profiles.update
  for (const [target, percent, result] of [
    [1, 50, snapshot('sync', [0.5])],
    [0, 500, snapshot('sync', [0.5], 5)],
    ['group', 110, snapshot('sync', [1.1], 1.1)],
    ['all', 95, snapshot('sync', [0.95], 0.95, 0.95)],
  ] as const) {
    const editor = sizes()
    expect([editor.slider.min, editor.slider.max, editor.slider.step]).toEqual(['50', '500', '5'])
    update.mockResolvedValueOnce(result)
    if (target === 0) {
      editor.select(1)
      expect(editor.slider.value).toBe('50')
    }
    editor.select(target)
    editor.set(percent)
    expect(editor.slider.getAttribute('aria-valuetext')).toBe(percent + '%')
    await act(async () => { editor.save() })
    expect(update).toHaveBeenLastCalledWith('codex', 0, target === 0
      ? { scale: 5 } : { groupScale: { target, percent } })
    expect(screen.queryByRole('dialog')).toBeNull()
  }
  const other = sizes('星星')
  expect(other.slider.value).toBe('95')
  expect(other.form.queryByText('分身 1')).toBeNull()
  other.close()
  expect(save).not.toHaveBeenCalled()
  save.mockResolvedValueOnce(snapshot('sync', [], 0.95, 0.95))
  await click('取消复制')
  expect(save).toHaveBeenLastCalledWith('codex', 0, { type: 'compose', count: 1, mode: 'sync' })
  expect(panel.queryByText('取消复制')).toBeNull()
  expect(screen.getAllByText('从桌面收起')).toHaveLength(2)
  expect(host.show).not.toHaveBeenCalled()
  expect(host.hideAll).not.toHaveBeenCalled()
})

it('locks both cards during save, keeps a failed draft and discards it when closed', async () => {
  const { host } = await setup(snapshot('free', [1.2]), ['codex'])
  let reject!: (error: Error) => void
  host.profiles.update.mockReturnValueOnce(new Promise<Snapshot>((_, fail) => { reject = fail }))
  const editor = sizes()
  editor.select(1)
  editor.set(350)
  fireEvent.change(editor.form.getByLabelText('昵称'), { target: { value: '小雨' } })
  editor.save()
  for (const name of ['取消复制', '收回所有', '收起 2 只', '召唤这组']) {
    expect(screen.getByText(name).matches(':disabled')).toBe(true)
  }
  expect(editor.slider.matches(':disabled')).toBe(true)
  expect(host.profiles.update).toHaveBeenCalledExactlyOnceWith('codex', 0,
    { name: '小雨', groupScale: { target: 1, percent: 350 } })
  await act(async () => reject(new Error('unwritable')))
  expect(editor.form.getByText(/未保存。/)).toBeTruthy()
  expect(editor.slider.value).toBe('350')
  expect(host.profiles.list).toHaveBeenCalledTimes(2)
  editor.close()
  const current = sizes()
  current.select(1)
  expect(current.slider.value).toBe('120')
  expect(host.profiles.update).toHaveBeenCalledOnce()
})

it('previews per-card copies and mixed sizes in memory without creating extra identities', async () => {
  render(<Workbench />)
  const card = within(screen.getByRole('article', { name: '小白' }))
  expect(card.getByLabelText('总数（含原件）')).toBeTruthy()
  await act(async () => { fireEvent.click(card.getByText('设置分身')) })
  expect(card.getByText(/仅预览 · 2 只/)).toBeTruthy()
  expect(screen.getAllByRole('article')).toHaveLength(2)
  const edit = sizes()
  edit.select(1)
  fireEvent.click(edit.form.getByRole('button', { name: '500%' }))
  await act(async () => { edit.save() })
  const again = sizes()
  expect(again.slider.value).toBe('100')
  again.select(1)
  expect(again.slider.value).toBe('500')
  again.select('all')
  again.set(50)
  await act(async () => { again.save() })
  const second = sizes('星星')
  expect(second.slider.value).toBe('50')
  fireEvent.click(second.form.getByRole('button', { name: '100%' }))
  expect(second.slider.value).toBe('100')
  second.close()
  expect(sizes('星星').slider.value).toBe('50')
})
