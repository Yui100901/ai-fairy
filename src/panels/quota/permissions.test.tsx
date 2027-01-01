// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Workbench } from '../../App'
import { defaults, type Profile, type Snapshot } from '../../profiles/model'
import { config, fixture, view } from '../../../tests/quotaFixture'

const voice = vi.hoisted(() => {
  const stop = vi.fn()
  return { stop, remind: vi.fn(() => stop) }
})
vi.mock('../../voice/speech', async importOriginal => {
  const speech = await importOriginal<typeof import('../../voice/speech')>()
  return { ...speech, useSpeech: (...args: Parameters<typeof speech.useSpeech>) =>
    ({ ...speech.useSpeech(...args), remind: voice.remind }) }
})

const packets: { name: string; data: unknown }[] = []
class Bus {
  constructor(readonly name: string) {}
  postMessage(data: unknown) {
    if (this.name.startsWith('ai-fairy:quota:')) packets.push({ name: this.name, data })
  }
  close() {}
}
beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('BroadcastChannel', Bus)
})
afterEach(() => {
  cleanup()
  localStorage.clear()
  packets.length = 0
  vi.clearAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

const card = (name: string) => within(screen.getByRole('article', { name }))
const wallet = () => view({
  runtime: 'dsh', observedAt: Date.now(), accountRef: null, items: [{
    id: 'recharge', group: '充值钱包', unit: 'currency', currency: 'CNY', window: '', remaining: 30, resetAt: null,
  }],
})
const both = config({ assigned: { codex: 'dsh', antigravity: 'dsh' }, active: ['dsh'], candidates: ['dsh'], order: {} })
const onlyB = { ...both, assigned: { antigravity: 'dsh' as const } }

async function start() {
  const { host, emit, reminders } = fixture()
  const initial = defaults()
  const pets = initial.pets.slice(0, 2).map((p, i) => ({
    ...p, name: i ? '乙' : '甲', runtime: 'dsh' as const, dshEnabled: true, dshBalance: true,
  }))
  let profiles: Snapshot = { ...initial, pets }
  let notify!: () => void
  const api = {
    list: async () => profiles, visual: vi.fn(), update: vi.fn(), recover: vi.fn(),
    watch: async (fn: () => void) => { notify = fn; return vi.fn() },
  }
  render(<Workbench host={{ ...host, profiles: api, list: async () => ['codex', 'antigravity'] }} />)
  await act(async () => vi.advanceTimersByTimeAsync(0))
  act(() => { emit(both); emit(wallet()) })
  expect(card('甲').getByText('30 CNY')).toBeTruthy()
  expect(card('乙').getByText('30 CNY')).toBeTruthy()
  expect(packets.some(p => p.name.endsWith('codex/0') && JSON.stringify(p.data).includes('30 CNY'))).toBe(true)
  async function update(patch: Partial<Profile>, revisions = 1) {
    profiles = { ...profiles, pets: profiles.pets.map((p, i) => i ? p : { ...p, ...patch, revision: p.revision + revisions }) }
    await act(async () => { notify(); await vi.advanceTimersByTimeAsync(0) })
  }
  return { emit, update, reminders, host }
}

it.each(['profile', 'rules'] as const)('immediately drops a revoked wallet when %s changes first', async first => {
  const { emit, update, host, reminders } = await start()
  if (first === 'profile') await update({ dshBalance: false })
  else act(() => emit(onlyB))
  expect(card('甲').queryByText('30 CNY')).toBeNull()
  expect(card('乙').getByText('30 CNY')).toBeTruthy()
  if (first === 'rules') await update({ dshBalance: false })
  act(() => emit(wallet()))
  expect(packets.filter(p => p.name.endsWith('codex/1')).every(p => JSON.stringify(p.data) === '[]')).toBe(true)
  fireEvent.click(screen.getByRole('tab', { name: '提醒设置' }))
  expect(screen.getByText(/本只未授权查询钱包余额/)).toBeTruthy()
  expect(screen.getByText(/共用此来源的精灵为乙。/)).toBeTruthy()
  if (first === 'profile') act(() => emit(onlyB))
  await update({ dshBalance: true })
  fireEvent.click(screen.getByRole('tab', { name: '我的精灵' }))
  expect(card('甲').queryByText('30 CNY')).toBeNull()
  const fresh = wallet()
  if (fresh.kind !== 'view') throw new Error('invalid test view')
  act(() => emit(both))
  expect(card('甲').queryByText('30 CNY')).toBeNull()
  act(() => emit(wallet()))
  expect(card('甲').queryByText('30 CNY')).toBeNull()
  expect(card('乙').getByText('30 CNY')).toBeTruthy()
  act(() => emit({ ...fresh, busy: true, reading: fresh.reading + 1 }))
  expect(card('甲').queryByText('30 CNY')).toBeNull()
  expect(packets.filter(p => p.name.endsWith('codex/2')).every(p => JSON.stringify(p.data) === '[]')).toBe(true)
  act(() => emit({ ...fresh, reading: fresh.reading + 1 }))
  expect(card('甲').getByText('30 CNY')).toBeTruthy()
  expect(host.quota.read).not.toHaveBeenCalled()
  expect(reminders.edit).not.toHaveBeenCalled()
})

it('keeps an in-flight shared read with the uninterrupted recipient only', async () => {
  const { emit, update } = await start()
  const read = wallet()
  if (read.kind !== 'view') throw new Error('invalid test view')
  const pending = { ...read, reading: read.reading + 1 }
  act(() => emit({ ...pending, busy: true }))
  await update({ dshBalance: false })
  act(() => emit(onlyB))
  act(() => emit(both))
  await update({ dshBalance: true })
  act(() => { emit(pending); emit(pending) })
  expect(card('甲').queryByText('30 CNY')).toBeNull()
  expect(card('乙').getByText('30 CNY')).toBeTruthy()
  act(() => emit({ ...pending, reading: pending.reading + 1 }))
  expect(card('甲').getByText('30 CNY')).toBeTruthy()
})

it('never forwards a wallet to the new channel after changing providers', async () => {
  const { emit, update } = await start()
  await update({ runtime: 'antigravity', dshEnabled: false, dshBalance: false, generation: 2 })
  expect(packets.filter(p => p.name.endsWith('codex/1')).every(p => JSON.stringify(p.data) === '[]')).toBe(true)
  expect(card('甲').queryByText('30 CNY')).toBeNull()
  act(() => {
    emit(config({ assigned: { codex: 'antigravity', antigravity: 'dsh' },
      active: ['antigravity', 'dsh'], candidates: ['antigravity', 'dsh'], order: {} }))
    emit(view({ runtime: 'antigravity', observedAt: Date.now(), accountRef: null, items: [
      { id: 'example', group: '分组', window: '短期', unit: 'percent', remaining: 62, resetAt: null },
    ] }))
    emit(wallet())
  })
  expect(card('甲').getByText('62%')).toBeTruthy()
  expect(card('甲').queryByText('30 CNY')).toBeNull()
  expect(card('乙').getByText('30 CNY')).toBeTruthy()
})

it('preserves the grant across renames and excludes hidden recipients without another request', async () => {
  const { emit, update, host, reminders } = await start()
  await update({ name: '小甲' })
  expect(card('小甲').getByText('30 CNY')).toBeTruthy()
  await update({ name: '小甲' })
  expect(card('小甲').getByText('30 CNY')).toBeTruthy()
  act(() => { emit({ ...onlyB, rules: { ...onlyB.rules, selected: { codex: 'off' } } }); emit(wallet()) })
  expect(card('小甲').queryByText('30 CNY')).toBeNull()
  expect(card('乙').getByText('30 CNY')).toBeTruthy()
  expect(host.quota.read).not.toHaveBeenCalled()
  expect(reminders.edit).not.toHaveBeenCalled()
})

it('hides the entire source after the last grant and cannot resurrect a retired reading', async () => {
  const { emit, update, reminders } = await start()
  const single = { ...both, assigned: { codex: 'dsh' as const } }
  act(() => emit(single))
  await update({ dshBalance: false })
  fireEvent.click(screen.getByRole('tab', { name: '提醒设置' }))
  expect(screen.queryByText('30 CNY')).toBeNull()
  const off = config({ active: [], candidates: ['dsh'], assigned: {}, order: {},
    rules: { ...both.rules, disabled: ['dsh'], revision: 2 } })
  act(() => { emit(off); emit(wallet()); emit(single) })
  await update({ dshBalance: true })
  act(() => { emit({ ...single, rules: { ...both.rules, revision: 3 } }); emit(wallet()) })
  expect(screen.queryByText('30 CNY')).toBeNull()
  const fresh = wallet()
  if (fresh.kind !== 'view') throw new Error('invalid test view')
  act(() => emit({ ...fresh, reading: fresh.reading + 1 }))
  expect(within(screen.getByRole('region', { name: 'DSH 额度' })).getByText('30 CNY')).toBeTruthy()
  expect(reminders.edit).not.toHaveBeenCalled()
})

it('stops an active spoken reminder without re-reading it for a newly bound profile', async () => {
  const { emit, update } = await start()
  await update({ runtime: 'codex', dshEnabled: false, dshBalance: false, generation: 2 })
  const item = { id: 'codex/primary', group: '测试', unit: 'percent' as const, remaining: 8, resetAt: null, window: '5 小时' }
  const offer = { kind: 'offer', ticket: 124, id: 'codex', revision: 1 } as const
  const alert = { ...offer, kind: 'show', item, motion: null, level: 'urgent', percent: 8,
    expires: Date.now() + 4500, voiceUntil: Date.now() + 3000 } as const
  act(() => {
    emit(config({ rules: { ...config().rules, quota: { codex: { mode: 'bubble', silent: false, voice: true } } } }))
    emit(view({ runtime: 'codex', observedAt: Date.now(), accountRef: 'first', items: [item] }))
    emit(offer)
    emit(alert)
  })
  expect(voice.remind).toHaveBeenCalledOnce()
  await update({ runtime: 'antigravity', generation: 3 })
  act(() => emit(alert))
  expect(voice.stop).toHaveBeenCalledOnce()
  expect(voice.remind).toHaveBeenCalledOnce()
  expect(card('甲').queryByText(/额度还剩/)).toBeNull()
})

it.each([false, true])('clears a coalesced revoke and restore before the next result (already reading: %s)', async busy => {
  const { emit, update, reminders, host } = await start()
  const read = wallet()
  if (read.kind !== 'view' || !read.snapshot) throw new Error('invalid test view')
  const next = { ...read, reading: read.reading + 1 }
  if (busy) act(() => emit({ ...next, busy: true }))
  await update({ dshBalance: true }, 2)
  expect(card('甲').queryByText(/CNY/)).toBeNull()
  // Normal polling hides every card's snapshot while a request is busy.
  if (!busy) expect(card('乙').getByText('30 CNY')).toBeTruthy()
  expect(packets.some(p => p.name.endsWith('codex/2'))).toBe(true)
  expect(packets.filter(p => p.name.endsWith('codex/2')).every(p => JSON.stringify(p.data) === '[]')).toBe(true)
  act(() => emit({ ...next, walletRevisions: { antigravity: 0 },
    snapshot: { ...read.snapshot!, items: [{ ...read.snapshot!.items[0]!, remaining: 72 }] } }))
  expect(card('甲').queryByText(/CNY/)).toBeNull()
  expect(card('乙').getByText('72 CNY')).toBeTruthy()
  expect(packets.filter(p => p.name.endsWith('codex/2')).every(p => !JSON.stringify(p.data).includes('72 CNY'))).toBe(true)
  act(() => emit({ ...next, reading: next.reading + 1, walletRevisions: { codex: 2, antigravity: 0 } }))
  expect(card('甲').getByText('30 CNY')).toBeTruthy()
  expect(reminders.edit).not.toHaveBeenCalled()
  expect(host.quota.read).not.toHaveBeenCalled()
})

it.each([
  ['pluginMissing', '未找到余额插件'],
  ['stale', '余额数据已过期'],
  ['signedOut', '请先在官方程序中登录'],
])('explains a DSH %s failure without exposing the previous wallet or retrying', async (error, reason) => {
  const { emit, reminders, host } = await start()
  packets.length = 0
  act(() => emit({ kind: 'view', source: 'dsh', reading: 124, busy: false, snapshot: null, error, status: null, limits: [] }))
  expect(screen.queryByText('30 CNY')).toBeNull()
  expect(packets.some(packet => JSON.stringify(packet.data).includes('30 CNY'))).toBe(false)
  fireEvent.click(screen.getByRole('tab', { name: '提醒设置' }))
  const panel = within(screen.getByRole('region', { name: 'DSH 额度' }))
  expect(panel.getByRole('status').textContent).toContain(reason)
  expect(panel.queryByText('30 CNY')).toBeNull()
  expect(host.quota.read).not.toHaveBeenCalled()
  expect(reminders.edit).not.toHaveBeenCalled()
  expect(voice.remind).not.toHaveBeenCalled()
})
