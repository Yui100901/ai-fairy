// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Workbench, FloatingPet } from '../../App'
import { pets, type PetId } from '../../preview/model'
import { defaults } from '../../profiles/model'
import * as life from '../../social/useLife'
import { standard, type Settings } from '../../social/model'
import type { QuotaApi, SourceId, Snapshot } from '../../quota/api'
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
function sourceField(name: string) {
  home()
  fireEvent.click(card(name).getByLabelText('设置' + name))
  return screen.getByLabelText(name + '的额度来源') as HTMLSelectElement
}
const saveSource = () => fireEvent.click(within(screen.getByRole('dialog')).getByText('保存'))
const tick = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
function host(ids: SourceId[], open: PetId[] = []) {
  const read = vi.fn<QuotaApi['read']>(async id => sample(id))
  const sources = vi.fn(async () => ids)
  return { quota: { read, sources }, list: async () => open, watch: async () => vi.fn(), drag: vi.fn(), show: vi.fn() }
}

it('automatically shares fresh data with the correct floating pet, including zero, without extra reads on hover', async () => {
  const desktop = host(['codex', 'codex', 'antigravity'], ['codex', 'antigravity'])
  const { read } = desktop.quota
  read.mockImplementation(async id => {
    if (id === 'antigravity') throw 'signedOut'
    return sample(id, 0)
  })
  render(<Workbench host={desktop} />)
  await tick()
  expect(card().getByText('0%')).toBeTruthy()
  expect(card('星星').queryByText(/额度|未启用|失败/)).toBeNull()
  alerts()
  expect(screen.queryByRole('region', { name: 'Antigravity 额度' })).toBeNull()
  for (const pet of pets.slice(0, 2)) {
    const floating = render(<FloatingPet pet={pet} host={desktop} />)
    const small = within(floating.container)
    const touch = small.getByLabelText('摸摸' + pet.name + '的头')
    expect(small.queryByText('余 0%')).toBeNull()
    fireEvent.mouseEnter(touch)
    expect(!!small.queryByText('余 0%')).toBe(pet.id === 'codex')
    fireEvent.mouseLeave(touch)
    expect(small.queryByText('余 0%')).toBeNull()
  }
  expect(JSON.stringify(packets)).not.toMatch(/private|sensitive|accountRef|observedAt/)
  expect(read.mock.calls).toEqual([['codex'], ['antigravity']])
  read.mockRejectedValueOnce('network')
  fireEvent.click(screen.getByRole('button', { name: '刷新' }))
  await tick()
  home()
  expect(card().queryByText('0%')).toBeNull()
  expect(screen.queryByText('查询失败')).toBeNull()
})

it('retains a per-pet source and the global off switch, and never falls back to another account', async () => {
  const desktop = host(['codex', 'glm'])
  const { read } = desktop.quota
  read.mockImplementation(async id => sample(id, id === 'glm' ? 49 : 89))
  const ui = render(<Workbench host={desktop} />)
  await tick()
  for (const name of ['星星', '小白']) {
    fireEvent.change(sourceField(name), { target: { value: 'glm' } })
    saveSource()
    expect(card(name).getByText('49%')).toBeTruthy()
    expect(card(name).queryByText('89%')).toBeNull()
  }
  expect(read.mock.calls).toEqual([['codex'], ['glm']])
  alerts()
  fireEvent.click(screen.getByRole('button', { name: '停用' }))
  expect(screen.queryByText('49%')).toBeNull()
  ui.unmount()
  read.mockClear()
  render(<Workbench host={desktop} />)
  await tick()
  expect(read).not.toHaveBeenCalled()
  alerts()
  expect(screen.queryByLabelText('小白的额度来源')).toBeNull()
  expect(sourceField('小白').value).toBe('glm')
  fireEvent.click(screen.getByLabelText('关闭设置'))
  alerts()
  fireEvent.click(screen.getByLabelText('智谱 GLM'))
  await tick()
  expect(read.mock.calls).toEqual([['glm']])
  desktop.quota.sources.mockResolvedValue(['codex'])
  await tick(30_000)
  home()
  expect(card().queryByRole('meter')).toBeNull()
  expect(read.mock.calls).toEqual([['glm']])
})

it('only keeps the visible pet polling with the house hidden, and pauses when both are hidden', async () => {
  const desktop = host(['codex', 'antigravity', 'claude'], ['codex'])
  const { read } = desktop.quota
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  render(<Workbench host={desktop} />)
  await tick()
  read.mockClear()
  hidden.mockReturnValue(true)
  fireEvent(document, new Event('visibilitychange'))
  await tick(300_000)
  expect(read.mock.calls).toEqual([['codex']])
  const off = host(['codex'])
  cleanup()
  render(<Workbench host={off} />)
  await tick(600_000)
  expect(off.quota.sources).not.toHaveBeenCalled()
  expect(off.quota.read).not.toHaveBeenCalled()
  hidden.mockReturnValue(false)
  fireEvent(document, new Event('visibilitychange'))
  await tick()
  expect(off.quota.read).toHaveBeenCalledOnce()
})

function desktopAlerts() {
  const received: unknown[] = []
  const channel = new Bus('ai-fairy:reactions:v1')
  channel.onmessage = ({ data }) => { if (data.action !== 'clear') received.push(data) }
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  return { received, hide(value: boolean) {
    hidden.mockReturnValue(value)
    fireEvent(document, new Event('visibilitychange'))
  } }
}

it('sends a hidden-house quota alert to the open second pet once across repeated restores', async () => {
  localStorage.setItem('fairy.quota.routing.v2', JSON.stringify({ selected: { antigravity: 'codex' } }))
  let open: PetId[] = ['antigravity']
  let changed!: () => void
  const desktop = { ...host(['codex']), list: async () => open,
    watch: async (listener: () => void) => { changed = listener; return vi.fn() } }
  const { received, hide } = desktopAlerts()
  const { read } = desktop.quota
  render(<Workbench host={desktop} />)
  await tick()
  expect(read).toHaveBeenCalledOnce()
  read.mockImplementation(async id => sample(id, 8))
  hide(true)
  await tick(300_000)
  expect(received).toEqual([{ id: 'antigravity', revision: 0, action: 'urgent', percent: 8 }])
  // A fresh opening must not replay the previous window's live bubble.
  open = ['codex']
  await act(async () => changed())
  open = ['antigravity']
  await act(async () => changed())
  for (let i = 0; i < 3; i++) {
    hide(false)
    await tick()
    hide(true)
    await tick()
  }
  expect(read).toHaveBeenCalledTimes(2)
  hide(false)
  await tick(300_000)
  expect(read).toHaveBeenCalledTimes(3)
  expect(received).toHaveLength(1)
  expect(desktop.show).not.toHaveBeenCalled()
})

it('leaves a hidden alert unmarked until an enabled, unpaused, opted-in window can receive it', async () => {
  const desktop = host(['codex'], ['codex', 'antigravity'])
  const profiles = defaults()
  const second = profiles.pets[1]!
  second.runtime = 'codex'
  second.alerts = false
  let changed!: () => void
  const api = { list: async () => structuredClone(profiles), visual: vi.fn(), update: vi.fn(), recover: vi.fn(),
    watch: async (listener: () => void) => { changed = listener; return vi.fn() } }
  const value: Settings = { pairs: [], storage: true, config: {
    revision: 1, mode: 'off', memory: false, reduced: false, experimental: false, pauseUntil: 0,
    pets: { codex: { ...standard, paused: true } }, abilities: {}, exclusions: [],
  } }
  vi.spyOn(life, 'useLifeSettings').mockReturnValue({
    value, typing: false, refresh: vi.fn(), failed: false, save: vi.fn(), pair: vi.fn(),
  })
  const { received, hide } = desktopAlerts()
  let send!: (sample: Snapshot) => void
  const quota = { ...desktop.quota, watch: async (listener: (s: Snapshot) => void) => { send = listener; return vi.fn() } }
  const reading = (remaining: number) => ({ ...sample('codex', remaining), accountRef: 'acct-1234567890abcdef' })
  quota.read.mockImplementation(async () => reading(65))
  const push = () => act(() => send(reading(18)))
  const marks = () => Object.keys(localStorage).filter(key => key.startsWith('fairy.quota.v7.'))
  const app = { ...desktop, profiles: api, quota }
  const view = render(<Workbench host={app} />)
  await tick()
  hide(true)
  push()
  expect(marks()).toHaveLength(0)
  second.alerts = true
  await act(async () => changed())
  view.rerender(<Workbench host={app} recording />)
  push()
  expect(received).toHaveLength(0)
  expect(marks()).toHaveLength(0)
  view.rerender(<Workbench host={app} />)
  hide(false)
  alerts()
  fireEvent.click(screen.getByLabelText('本次勿扰'))
  hide(true)
  push()
  expect(marks()).toHaveLength(0)
  hide(false)
  fireEvent.click(screen.getByLabelText('本次勿扰'))
  hide(true)
  push()
  expect(received).toEqual([{ id: 'antigravity', revision: 0, action: 'low', percent: 18 }])
  expect(marks()).toHaveLength(1)
  hide(false)
  await tick(5_000)
  push()
  expect(received).toHaveLength(1)
  expect(quota.read).toHaveBeenCalledOnce()
  expect(desktop.show).not.toHaveBeenCalled()
})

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

it('detects a newly configured local status line, polls it every 30s and hides an unusable result', async () => {
  const desktop = host([])
  const { read, sources } = desktop.quota
  render(<Workbench host={desktop} />)
  await tick()
  expect(read).not.toHaveBeenCalled()
  sources.mockResolvedValue(['claude'])
  alerts()
  fireEvent.click(screen.getByText('重新检测额度'))
  await tick()
  expect(read.mock.calls).toEqual([['claude']])
  expect(screen.getByRole('region', { name: 'Claude Code 额度' })).toBeTruthy()
  read.mockResolvedValueOnce(sample('claude', 110))
  await tick(30_000)
  expect(read).toHaveBeenCalledTimes(2)
  expect(screen.queryByRole('region', { name: 'Claude Code 额度' })).toBeNull()
})

it('keeps wallet values private to DSH and only queries after separate plugin permission', async () => {
  const desktop = host(['dsh'])
  const { read } = desktop.quota
  const profiles = defaults()
  const third = { ...profiles.pets[0]!, id: 'dsh' as const, runtime: 'dsh' as const, name: '小鲸',
    dshEnabled: true, dshBalance: false }
  profiles.pets.push(third)
  let notify!: () => void
  const api = { list: async () => structuredClone(profiles), visual: vi.fn(), update: vi.fn(), recover: vi.fn(),
    watch: async (listener: () => void) => { notify = listener; return vi.fn() } }
  read.mockResolvedValue({ ...sample('dsh'), items: [{
    id: 'recharge', group: '充值钱包', unit: 'currency', currency: 'CNY', window: '', remaining: 24.5, resetAt: null,
  }] })
  render(<Workbench host={{ ...desktop, profiles: api }} />)
  await tick()
  expect(read).not.toHaveBeenCalled()
  third.dshBalance = true
  await act(async () => notify())
  expect(read.mock.calls).toEqual([['dsh']])
  expect(card('小鲸').getByText('24.5 CNY')).toBeTruthy()
  expect(card().queryByText('24.5 CNY')).toBeNull()
  expect(within(sourceField('小白')).queryByText('DSH')).toBeNull()
  fireEvent.click(screen.getByLabelText('关闭设置'))
  alerts()
  third.dshBalance = false
  await act(async () => notify())
  expect(screen.queryByText('24.5 CNY')).toBeNull()
  await tick(300_000)
  expect(read).toHaveBeenCalledOnce()
})

it('lists only effective DSH wallet grants and refreshes the reminder without reading on target changes', async () => {
  const desktop = host(['dsh'])
  const { read, sources } = desktop.quota
  read.mockResolvedValue({ ...sample('dsh'), items: [{
    id: 'recharge', group: '充值钱包', unit: 'currency', currency: 'CNY', window: '', remaining: 30, resetAt: null,
  }] })
  const profiles = defaults()
  const first = { ...profiles.pets[0]!, name: '甲', runtime: 'dsh' as const, dshEnabled: true, dshBalance: true }
  const second = { ...first, id: profiles.pets[1]!.id, name: '乙', dshBalance: false }
  profiles.pets = [first, second]
  let notify!: () => void
  const api = { list: async () => structuredClone(profiles), visual: vi.fn(), update: vi.fn(), recover: vi.fn(),
    watch: async (listener: () => void) => { notify = listener; return vi.fn() } }
  render(<Workbench host={{ ...desktop, profiles: api }} />)
  await tick()
  alerts()
  const target = (value: PetId) => fireEvent.change(screen.getByLabelText('提醒目标精灵'), { target: { value } })
  const select = (value: string) => fireEvent.change(screen.getByLabelText('提醒显示来源'), { target: { value } })
  const shared = () => screen.queryByText(/共用此来源的精灵为/)?.textContent?.trim()
  expect(shared()).toBe('共用此来源的精灵为甲。')
  target(second.id)
  expect(shared()).toBe('共用此来源的精灵为甲。')
  expect(screen.getByText(/本只未授权查询钱包余额/)).toBeTruthy()
  expect(read.mock.calls).toEqual([['dsh']])

  second.dshEnabled = false
  await act(async () => notify())
  expect(screen.getByText(/本只未启用 DSH/)).toBeTruthy()
  expect(shared()).toBe('共用此来源的精灵为甲。')
  second.dshEnabled = true
  second.dshBalance = true
  await act(async () => notify())
  expect(shared()).toBe('共用此来源的精灵为甲、乙。')
  read.mockClear()
  select('off')
  expect(screen.getByText(/本只已隐藏读数/)).toBeTruthy()
  target(first.id)
  expect(shared()).toBe('共用此来源的精灵为甲。')
  target(second.id)
  select('')
  expect(shared()).toBe('共用此来源的精灵为甲、乙。')
  fireEvent.click(screen.getByLabelText('DSH'))
  expect(shared()).toBeUndefined()
  expect(screen.getByText(/全局查询已停用/)).toBeTruthy()
  await tick()
  expect(read).not.toHaveBeenCalled()

  fireEvent.click(screen.getByLabelText('DSH'))
  await tick()
  first.dshBalance = false
  await act(async () => notify())
  expect(shared()).toBe('共用此来源的精灵为乙。')
  read.mockClear()
  sources.mockResolvedValue([])
  await tick(30_000)
  expect(shared()).toBeUndefined()
  expect(screen.getByText(/来源不可用/)).toBeTruthy()
  sources.mockResolvedValue(['dsh'])
  second.dshBalance = false
  await act(async () => notify())
  expect(shared()).toBeUndefined()
  expect(screen.getByText('当前没有精灵可自动显示钱包余额。')).toBeTruthy()
  expect(screen.getByText(/本只未授权查询钱包余额/)).toBeTruthy()
  await tick(300_000)
  expect(read).not.toHaveBeenCalled()
})

it('isolates two DSH profiles sharing a look and persists an explicit source for an unbound owner', async () => {
  const desktop = host(['codex', 'dsh'])
  const { read } = desktop.quota
  const profiles = defaults()
  const [first, second, third] = ['a', 'b', 'c'].map((hex, index) => ({
    ...profiles.pets[0]!, id: 'pet-' + hex.repeat(32), name: ['甲', '乙', '丙'][index]!,
    runtime: index < 2 ? 'dsh' as const : 'unbound' as const,
    dshEnabled: index < 2, dshBalance: index === 0,
  }))
  profiles.pets = [first!, second!, third!]
  const api = { list: async () => structuredClone(profiles), visual: vi.fn(), update: vi.fn(), recover: vi.fn(),
    watch: async () => vi.fn() }
  read.mockImplementation(async id => id === 'dsh' ? { ...sample(id), items: [{
    id: 'recharge', group: '充值钱包', unit: 'currency', currency: 'CNY', window: '', remaining: 30, resetAt: null,
  }] } : sample(id))
  function mount() { return render(<Workbench host={{ ...desktop, profiles: api }} />) }
  const ui = mount()
  await tick()
  expect(read.mock.calls).toEqual([['dsh']])
  expect(card('甲').getByText('30 CNY')).toBeTruthy()
  expect(card('乙').queryByText('30 CNY')).toBeNull()
  expect(card('丙').queryByText('62%')).toBeNull()
  fireEvent.change(sourceField('丙'), { target: { value: 'codex' } })
  saveSource()
  await tick()
  home()
  expect(card('丙').getByText('62%')).toBeTruthy()
  ui.unmount()
  profiles.pets.reverse()
  const reopened = mount()
  await tick()
  expect(card('丙').getByText('62%')).toBeTruthy()
  expect(card('乙').queryByText('30 CNY')).toBeNull()
  reopened.unmount()
  profiles.pets = [first!, second!]
  mount()
  await tick()
  expect(JSON.stringify(localStorage)).not.toContain(third!.id)
})

it('keeps one reminder target per card and shares the source without changing another pet’s preference', async () => {
  const desktop = host(['codex', 'antigravity'])
  render(<Workbench host={desktop} />)
  await tick()
  fireEvent.click(card('星星').getByRole('button', { name: '额度详情' }))
  const target = screen.getByLabelText('提醒目标精灵') as HTMLSelectElement
  expect(target.value).toBe('antigravity')
  fireEvent.change(screen.getByLabelText('提醒显示来源'), { target: { value: 'codex' } })
  await tick()
  expect(screen.getByText(/当前账号阈值.*小白、星星.*同一读数只由一只已开启提醒的精灵提示/)).toBeTruthy()
  const enabled = () => screen.getByLabelText('本只额度提醒') as HTMLInputElement
  fireEvent.click(enabled())
  await tick()
  expect(enabled().checked).toBe(false)
  fireEvent.change(target, { target: { value: 'codex' } })
  expect(enabled().checked).toBe(true)
  expect(desktop.quota.read.mock.calls.filter(([id]) => id === 'codex')).toHaveLength(1)
  fireEvent.click(screen.getByLabelText('本次勿扰'))
  expect(screen.getByText(/本次勿扰中/)).toBeTruthy()
  fireEvent.click(screen.getByLabelText('本次勿扰'))
  fireEvent.click(screen.getByLabelText('Codex'))
  expect(screen.getByText(/全局查询已停用/)).toBeTruthy()
  home()
  expect(card().queryByRole('meter')).toBeNull()
  expect(card('星星').queryByRole('meter')).toBeNull()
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
