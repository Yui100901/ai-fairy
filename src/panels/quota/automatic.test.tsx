// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Workbench } from '../../App'
import { config, fixture, view } from '../../../tests/quotaFixture'
import { defaults } from '../../profiles/model'
import type { SourceId, Snapshot } from '../../quota/api'
import { project, usePetQuota, usePublishQuota } from './petQuota'

const packets: unknown[] = []
class Bus {
  static all = new Set<Bus>()
  onmessage?: (event: MessageEvent) => void
  constructor(readonly name: string) { Bus.all.add(this) }
  postMessage(data: unknown) {
    if (this.name.startsWith('ai-fairy:quota:')) packets.push(data)
    for (const other of Bus.all) {
      if (other.name === this.name && other !== this) other.onmessage?.(new MessageEvent('message', { data }))
    }
  }
  close() { Bus.all.delete(this) }
}
beforeEach(() => {
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) { this.open = true },
    close(this: HTMLDialogElement) { this.open = false },
  })
  vi.useFakeTimers()
  vi.setSystemTime(1_800_000_000_000)
  vi.stubGlobal('BroadcastChannel', Bus)
})
afterEach(() => {
  cleanup()
  localStorage.clear()
  packets.length = 0
  Bus.all.clear()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

const sample = (runtime: SourceId, remaining = 62, resetAt: number | null = null): Snapshot => ({
  runtime, observedAt: Date.now(), accountRef: runtime === 'codex' ? 'sensitive-ref' : null,
  items: [{ id: 'codex/primary', group: 'user@private.invalid', window: '5 小时', remaining, resetAt, unit: 'percent' }],
})
const home = () => fireEvent.click(screen.getByRole('tab', { name: '我的精灵' }))
const alerts = () => fireEvent.click(screen.getByRole('tab', { name: '提醒设置' }))
const card = (name = '小白') => within(screen.getByRole('article', { name }))
const tick = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })

it('expires the floating projection at reset and isolates old revisions, unknown labels and late replies', async () => {
  const pet = defaults().pets[0]!
  const snapshot = sample('codex', 62, Date.now() + 1500)
  const view = { busy: false, snapshot }
  renderHook(() => usePublishQuota(pet, true, view))
  const current = renderHook(() => usePetQuota(pet))
  const old = renderHook(() => usePetQuota({ ...pet, revision: 42 }))
  expect(old.result.current).toEqual([])
  expect(current.result.current[0]?.value).toBe('62%')
  expect(project({ ...view, busy: true })).toEqual([])
  expect(project({ ...view, error: 'expired' })).toEqual([])
  expect(project({ ...view, snapshot: { ...snapshot, observedAt: Date.now() - 300_000 } })).toEqual([])
  await tick(1500)
  expect(current.result.current).toEqual([])
  expect(project(view)).toEqual([])
})

it('focuses the only calendar from play and preserves the unfinished entry across tab switches', async () => {
  render(<Workbench />)
  await tick()
  fireEvent.click(screen.getByRole('tab', { name: '互动与旅行' }))
  fireEvent.click(screen.getByText('管理精灵日历与定时提醒'))
  expect(document.activeElement?.textContent).toMatch(/^精灵日历/)
  expect(screen.getByRole('tab', { name: '提醒设置', selected: true })).toBeTruthy()
  fireEvent.click(screen.getByText('新建安排'))
  fireEvent.change(screen.getByLabelText('台词'), { target: { value: '喝一杯水' } })
  home()
  alerts()
  expect(screen.getAllByDisplayValue('喝一杯水')).toHaveLength(1)
})

it('projects the same two sanitized rows to a pinned strip without reading anything on knock', async () => {
  const { QuotaStrip, knockQuota } = await import('./QuotaStrip')
  const pet = defaults().pets[0]!
  const snapshot = sample('codex', 0, Date.now() + 2000)
  const view = { busy: false, snapshot }
  const publisher = renderHook(({ on }) => usePublishQuota(pet, on, view), { initialProps: { on: true } })
  const pin = render(<QuotaStrip id={pet.id} revision={pet.revision} />)
  expect(pin.container.textContent).toContain('余 0%')
  expect(pin.container.textContent).not.toContain('private.invalid')
  expect(pin.container.textContent).not.toContain('sensitive-ref')
  const sent = packets.length
  act(() => knockQuota(pet))
  expect(pin.container.querySelector('[data-tap]')).toBeTruthy()
  await tick(550)
  expect(pin.container.querySelector('[data-tap]')).toBeNull()
  expect(packets).toHaveLength(sent)
  publisher.rerender({ on: false })
  expect(pin.container.textContent).toBe('')
  publisher.rerender({ on: true })
  expect(pin.container.textContent).toContain('余 0%')
  await tick(1500)
  expect(pin.container.textContent).toBe('')
  pin.unmount()
  publisher.unmount()
  expect(Bus.all.size).toBe(0)
})

it('retires a tap on a refreshed, withdrawn or hidden strip without replaying it on restore', async () => {
  const { QuotaStrip, knockQuota } = await import('./QuotaStrip')
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  const pet = defaults().pets[0]!
  const publisher = renderHook(({ enabled, view }) => usePublishQuota(pet, enabled, view), {
    initialProps: { enabled: true, view: { busy: false, snapshot: sample('codex', 0) } },
  })
  const pin = render(<QuotaStrip id={pet.id} revision={pet.revision} />)
  const tapped = () => !!pin.container.querySelector('[data-tap]')
  act(() => knockQuota(pet))
  expect(tapped()).toBe(true)
  await tick(100)
  const view = { busy: false, snapshot: sample('codex', 5) }
  publisher.rerender({ enabled: true, view })
  await tick(450)
  expect(pin.container.textContent).toContain('余 5%')
  expect(tapped()).toBe(false)
  act(() => knockQuota(pet))
  publisher.rerender({ enabled: false, view })
  expect(pin.container.textContent).toBe('')
  publisher.rerender({ enabled: true, view })
  expect(tapped()).toBe(false)
  act(() => knockQuota(pet))
  expect(tapped()).toBe(true)
  for (const value of [true, false]) {
    hidden.mockReturnValue(value)
    fireEvent(document, new Event('visibilitychange'))
  }
  expect(tapped()).toBe(false)
})

it('links a filtered reminder rule to the same pet draft and survives a restart without a second query', async () => {
  const { host, reminders, emit } = fixture()
  const app = render(<Workbench host={host} />)
  await tick()
  const initial = config({ assigned: { codex: 'codex', antigravity: 'codex' }, order: { codex: ['codex', 'antigravity'] } })
  const rules = { ...initial.rules, selected: { antigravity: 'codex' as const } }
  act(() => { emit({ ...initial, rules }); emit(view(sample('codex'))) })
  alerts()
  fireEvent.change(screen.getByLabelText('首选精灵'), { target: { value: 'antigravity' } })
  expect(reminders.edit).toHaveBeenLastCalledWith(123, 1, { kind: 'route', source: 'codex', value: { primary: 'antigravity' } })
  const primary = { ...rules, revision: 2, routes: { codex: { primary: 'antigravity' } } }
  act(() => emit({ ...initial, rules: primary }))
  fireEvent.change(screen.getByLabelText('候补精灵'), { target: { value: 'codex' } })
  expect(reminders.edit).toHaveBeenLastCalledWith(123, 2, { kind: 'route', source: 'codex',
    value: { primary: 'antigravity', backup: 'codex' } })
  const saved = { ...rules, revision: 3, routes: { codex: { primary: 'antigravity', backup: 'codex' } } }
  act(() => emit({ ...initial, rules: saved, order: { codex: ['antigravity', 'codex'] } }))
  fireEvent.click(screen.getByText(/提醒总览/))
  fireEvent.change(screen.getByLabelText('按精灵筛选'), { target: { value: 'antigravity' } })
  fireEvent.change(screen.getByLabelText('启停状态'), { target: { value: 'on' } })
  expect(screen.queryByRole('button', { name: '小白的额度规则' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '星星的额度规则' }))
  const form = within(screen.getByRole('dialog'))
  expect(form.getByRole('tab', { name: '提醒与监控', selected: true })).toBeTruthy()
  expect(form.getByLabelText<HTMLSelectElement>('首选精灵').value).toBe('antigravity')
  fireEvent.change(form.getByLabelText('触发动作'), { target: { value: 'happy' } })
  expect(reminders.edit).toHaveBeenLastCalledWith(123, 3, { kind: 'present', id: 'antigravity',
    value: { mode: 'motion', trigger: 'happy', silent: false, voice: false } })
  const persisted = { ...saved, revision: 4, quota: { antigravity: {
    mode: 'motion' as const, trigger: 'happy' as const, recovery: 'playing' as const, silent: true, voice: true,
  } } }
  act(() => emit({ ...initial, rules: persisted }))
  fireEvent.click(form.getByText('保存'))
  await tick()
  expect(host.quota.read).not.toHaveBeenCalled()
  app.unmount()
  render(<Workbench host={host} />)
  await tick()
  act(() => emit({ ...initial, rules: persisted }))
  alerts()
  fireEvent.change(screen.getByLabelText('提醒目标精灵'), { target: { value: 'antigravity' } })
  expect(screen.getByLabelText<HTMLSelectElement>('首选精灵').value).toBe('antigravity')
  expect(screen.getByLabelText<HTMLSelectElement>('候补精灵').value).toBe('codex')
  expect(screen.getByLabelText<HTMLSelectElement>('触发动作').value).toBe('happy')
  expect(screen.getByLabelText<HTMLInputElement>('恢复时静默').checked).toBe(true)
  expect(screen.getByLabelText<HTMLInputElement>('本机语音提示').checked).toBe(true)
  fireEvent.click(screen.getByLabelText('恢复时静默'))
  expect(reminders.edit).toHaveBeenLastCalledWith(123, 4, { kind: 'present', id: 'antigravity',
    value: { ...persisted.quota.antigravity, silent: false } })
  expect(host.quota.read).not.toHaveBeenCalled()
})

it('renders only the granted DSH wallet and revokes its card on the next projection', async () => {
  const { host, emit } = fixture()
  const profiles = defaults()
  const first = { ...profiles.pets[0]!, name: '甲', runtime: 'dsh' as const, dshEnabled: true, dshBalance: true }
  const second = { ...first, id: profiles.pets[1]!.id, name: '乙', dshBalance: false }
  profiles.pets = [first, second]
  const api = { list: async () => profiles, visual: vi.fn(), update: vi.fn(), recover: vi.fn(), watch: async () => vi.fn() }
  render(<Workbench host={{ ...host, profiles: api }} />)
  await tick()
  act(() => {
    emit(config({ assigned: { codex: 'dsh' }, active: ['dsh'], candidates: ['dsh'], order: {} }))
    emit(view({ ...sample('dsh'), items: [{
      id: 'recharge', group: '充值钱包', unit: 'currency', currency: 'CNY', window: '', remaining: 30, resetAt: null,
    }] }))
  })
  expect(card('甲').getByText('30 CNY')).toBeTruthy()
  expect(card('乙').queryByText('30 CNY')).toBeNull()
  alerts()
  fireEvent.change(screen.getByLabelText('提醒目标精灵'), { target: { value: second.id } })
  expect(screen.getByText(/本只未授权查询钱包余额/)).toBeTruthy()
  expect(screen.getByText(/共用此来源的精灵为甲。/)).toBeTruthy()
  expect(screen.queryByLabelText('本只额度表现')).toBeNull()
  act(() => emit(config({ assigned: {}, active: [], candidates: [], order: {} })))
  expect(screen.queryByText('30 CNY')).toBeNull()
  expect(host.quota.read).not.toHaveBeenCalled()
})
