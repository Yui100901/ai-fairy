// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { defaults } from '../../profiles/model'
import { QuotaPanel } from './QuotaPanel'
import type { QuotaApi, QuotaItem, Snapshot } from '../../quota/api'

const account = 'acct-1234567890abcdef'
const minute = 60_000
const now = 1_800_000_000_000
const sample = (remaining: number | null, fields: Partial<QuotaItem> = {}): QuotaItem => ({
  id: 'primary', group: '基础组', window: '5 小时', unit: 'percent', remaining, resetAt: null, ...fields,
})
const snapshot = (remaining = 35, fields: Partial<Snapshot> = {}): Snapshot => ({
  runtime: 'codex', accountRef: account, observedAt: Date.now(), items: [sample(remaining)], ...fields,
})
const advance = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
const click = async (name: string) => {
  fireEvent.click(screen.getByText(name))
  await advance()
}
function setup() {
  const pets = defaults().pets
  pets[1]!.runtime = 'codex'
  const read = vi.fn<QuotaApi['read']>(async () => snapshot())
  const off = vi.fn()
  let send!: (s: Snapshot) => void
  const watch = vi.fn(async (listener: (s: Snapshot) => void) => { send = listener; return off })
  const alert = vi.fn<(id: string, level: string) => boolean>(() => true)
  const shown = vi.fn<(item: QuotaItem) => void>()
  const props = {
    pets, api: { read, watch }, onAccount: vi.fn(), onQuiet: vi.fn(),
    onAlert: (id: string, level: string, item: QuotaItem) => {
      shown(item)
      return alert(id, level)
    },
  }
  const ui = render(<QuotaPanel {...props} />)
  const push = (s: Snapshot) => act(() => send(s))
  return { ...props, ...ui, props, read, push, off, shown, onAlert: alert }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(now)
})
afterEach(() => {
  cleanup()
  localStorage.clear()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

it('is opt-in and coalesces two pets, manual reads, timers and visibility resumes', async () => {
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  const { read, api, off } = setup()
  await advance(5 * minute)
  expect(api.watch).not.toHaveBeenCalled()
  expect(read).not.toHaveBeenCalled()
  await click('启用查询')
  expect(read).toHaveBeenCalledOnce()
  expect(screen.getByText('小白、星星')).toBeTruthy()
  let finish!: (s: Snapshot) => void
  read.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  await advance(5 * minute)
  fireEvent.click(screen.getByText('查询中…'))
  fireEvent(document, new Event('visibilitychange'))
  await advance(5 * minute)
  expect(read).toHaveBeenCalledTimes(2)
  await act(async () => finish(snapshot()))
  hidden.mockReturnValue(true)
  fireEvent(document, new Event('visibilitychange'))
  await advance(25 * minute)
  expect(read).toHaveBeenCalledTimes(2)
  hidden.mockReturnValue(false)
  fireEvent(document, new Event('visibilitychange'))
  await advance()
  expect(read).toHaveBeenCalledTimes(3)
  await click('停用')
  expect(off).toHaveBeenCalledOnce()
  expect(screen.queryByText('35%')).toBeNull()
  await advance(12 * minute)
  expect(read).toHaveBeenCalledTimes(3)
})

it('backs off after failures without losing the successful snapshot or inventing a zero', async () => {
  const { read, onAlert } = setup()
  await click('启用查询')
  const last = screen.getByText(/最近成功/).textContent
  read.mockRejectedValue('network')
  await click('刷新')
  for (const delay of [5, 10, 20, 30, 30]) {
    const count = read.mock.calls.length
    await advance(delay * minute - 1)
    expect(read).toHaveBeenCalledTimes(count)
    await advance(1)
    expect(read).toHaveBeenCalledTimes(count + 1)
    expect(screen.getByText('35%')).toBeTruthy()
    expect(screen.getByText(/已过期/)).toBeTruthy()
    expect(screen.getByText(/最近成功/).textContent).toEqual(last)
  }
  read.mockImplementation(async () => snapshot(48))
  await click('刷新')
  const count = read.mock.calls.length
  await advance(5 * minute)
  expect(read).toHaveBeenCalledTimes(count + 1)
  expect(screen.getByText('48%')).toBeTruthy()
  expect(onAlert).not.toHaveBeenCalled()
})

it('deduplicates low quota across restart and only celebrates an observed recovery', async () => {
  const resetAt = now + 2 * minute
  const low = () => snapshot(8, { items: [sample(8, { resetAt })] })
  const first = setup()
  await click('启用查询')
  first.push(low())
  first.push(low())
  expect(first.onAlert.mock.calls).toEqual([['codex', 'urgent']])
  first.unmount()
  const { read, onAlert, push } = setup()
  read.mockImplementationOnce(async () => low())
  await click('启用查询')
  read.mockRejectedValue('timeout')
  await click('刷新')
  await advance(2 * minute)
  expect(read).toHaveBeenCalledTimes(3)
  expect(screen.getByText('8%')).toBeTruthy()
  expect(screen.getByText(/重置时间已过/)).toBeTruthy()
  expect(onAlert).not.toHaveBeenCalled()
  push(snapshot(85))
  push(snapshot(85))
  expect(onAlert.mock.calls).toEqual([['codex', 'restored']])
  push(snapshot(8))
  expect(onAlert.mock.calls.at(-1)).toEqual(['codex', 'urgent'])
})

it('only marks accepted reminders, respects quiet and per-pet mutes and escalates once', async () => {
  const { onAlert, push, props, rerender } = setup()
  await click('启用查询')
  onAlert.mockReturnValueOnce(false)
  push(snapshot(20))
  expect(localStorage.length).toBe(0)
  push(snapshot(20))
  push(snapshot(20))
  await click('本次勿扰')
  push(snapshot(10))
  await click('本次勿扰')
  expect(props.onQuiet.mock.calls).toEqual([[true], [false]])
  props.pets[0]!.alerts = false
  rerender(<QuotaPanel {...props} />)
  push(snapshot(10))
  rerender(<QuotaPanel {...props} muted />)
  push(snapshot(0))
  rerender(<QuotaPanel {...props} />)
  push(snapshot(0))
  push(snapshot(0))
  expect(onAlert.mock.calls).toEqual([
    ['codex', 'low'], ['codex', 'low'], ['antigravity', 'urgent'], ['antigravity', 'empty'],
  ])
  props.pets[1]!.alerts = false
  rerender(<QuotaPanel {...props} />)
  push(snapshot(85))
  expect(onAlert).toHaveBeenCalledTimes(4)
})

it('isolates accounts and discards stale replies, stale pushes and callbacks after disable', async () => {
  const { read, onAccount, onAlert, push } = setup()
  let finish!: (s: Snapshot) => void
  read.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  await click('启用查询')
  const second = 'acct-abcdef0123456789'
  await advance(200)
  push(snapshot(85, { accountRef: second }))
  await act(async () => finish(snapshot(7)))
  push(snapshot(6, { observedAt: now }))
  push(snapshot(5, { runtime: 'antigravity' }))
  expect(screen.getByText('85%')).toBeTruthy()
  expect(onAccount.mock.calls).toEqual([['codex', second]])
  expect(onAlert).not.toHaveBeenCalled()
  await advance(50)
  push(snapshot(6))
  expect(onAccount.mock.calls.at(-1)).toEqual(['codex', account])
  expect(onAlert).toHaveBeenCalledOnce()
  read.mockRejectedValueOnce('signedOut')
  await click('刷新')
  expect(screen.queryByText('6%')).toBeNull()
  expect(onAccount.mock.calls.at(-1)).toEqual(['codex', null])
  await click('停用')
  push(snapshot(0))
  expect(onAlert).toHaveBeenCalledOnce()
})

it('keeps model groups and currencies distinct, skips missing items and opts into custom thresholds', async () => {
  const { push, onAlert } = setup()
  await click('启用查询')
  const usage = snapshot(0, { items: [
    sample(null), sample(0, { unit: 'count', group: '次数组' }),
    sample(3.25, { unit: 'currency', currency: 'USD' }),
    sample(2.5, { unit: 'currency', currency: 'EUR' }),
    sample(2.5, { unit: 'currency', currency: 'EUR' }),
    sample(-4, { group: '未知组' }),
  ] })
  push(usage)
  expect(screen.getAllByText('不可用')).toHaveLength(2)
  expect(screen.getByText('0 次')).toBeTruthy()
  expect(screen.getByText('3.25 USD')).toBeTruthy()
  expect(screen.getByText('2.5 EUR')).toBeTruthy()
  expect(onAlert).not.toHaveBeenCalled()
  const item = within(screen.getByText('2.5 EUR').closest('li')!)
  fireEvent.click(item.getByText('设置提醒阈值'))
  fireEvent.change(item.getByRole('spinbutton'), { target: { value: '3' } })
  fireEvent.click(item.getByText('保存'))
  push(usage)
  expect(onAlert.mock.calls).toEqual([['codex', 'low']])
  expect(JSON.stringify(localStorage)).not.toMatch(/3\.25|2\.5|基础组|次数组|primary/)
})

it('clears unidentified accounts on disconnect and never persists a raw or unknown identity', async () => {
  const { read, onAlert, push } = setup()
  const unknown = snapshot(8, { accountRef: null })
  read.mockResolvedValueOnce(unknown)
  await click('启用查询')
  push(unknown)
  expect(onAlert).toHaveBeenCalledOnce()
  read.mockRejectedValueOnce('disconnected')
  await click('刷新')
  push(unknown)
  expect(onAlert).toHaveBeenCalledTimes(2)
  await advance(5)
  push(snapshot(5, { accountRef: 'not-an-opaque-reference' }))
  expect(onAlert).toHaveBeenCalledTimes(3)
  expect(localStorage.length).toBe(0)
  read.mockRejectedValueOnce('signedOut')
  await click('刷新')
  expect(screen.queryByText('5%')).toBeNull()
})

it('retains recent data on an empty result and discards it on confirmed account change', async () => {
  const { read, push, onAlert } = setup()
  await click('启用查询')
  const last = screen.getByText(/最近成功/).textContent
  await advance(1000)
  read.mockResolvedValueOnce(snapshot(0, { items: [] }))
  await click('刷新')
  expect(screen.getByText('35%')).toBeTruthy()
  expect(screen.getByText(/最近成功/).textContent).toEqual(last)
  await advance(1000)
  push(snapshot(0, { accountRef: null, items: [sample(null)] }))
  expect(screen.queryByText('35%')).toBeNull()
  expect(screen.getByText('尚无成功记录')).toBeTruthy()
  expect(screen.getByText('不可用')).toBeTruthy()
  expect(onAlert).not.toHaveBeenCalled()
})

it('handles a sleeping host, expired observations and a new reset cycle', async () => {
  const { read, onAlert, push } = setup()
  await click('启用查询')
  const resetAt = now + minute
  push(snapshot(8, { items: [sample(8, { resetAt })] }))
  expect(onAlert.mock.calls).toEqual([['codex', 'urgent']])
  vi.setSystemTime(now + 60 * minute)
  read.mockResolvedValueOnce(snapshot(0, { items: [sample(0, { resetAt })] }))
  fireEvent(window, new Event('focus'))
  fireEvent(window, new Event('focus'))
  await advance()
  expect(read).toHaveBeenCalledTimes(2)
  expect(onAlert).toHaveBeenCalledOnce()
  push(snapshot(8, { items: [sample(8, { resetAt: Date.now() + minute })] }))
  expect(onAlert).toHaveBeenCalledTimes(2)
  push(snapshot(85, { observedAt: now }))
  expect(onAlert).toHaveBeenCalledTimes(2)
})

it('checks each runtime only after consent, independent of a missing sibling CLI', async () => {
  const { read, props, rerender, onAlert } = setup()
  rerender(<QuotaPanel {...props} pets={defaults().pets} />)
  const codex = within(screen.getByLabelText('Codex 额度'))
  const agy = within(screen.getByLabelText('Antigravity 额度'))
  read.mockRejectedValueOnce('missing')
  fireEvent.click(codex.getByText('启用查询'))
  await advance()
  expect(read.mock.calls).toEqual([['codex']])
  expect(codex.getByText('未找到 CLI')).toBeTruthy()
  read.mockResolvedValueOnce(snapshot(10, { runtime: 'antigravity' }))
  fireEvent.click(agy.getByText('启用查询'))
  await advance()
  expect(agy.getByText('10%')).toBeTruthy()
  expect(onAlert.mock.calls).toEqual([['antigravity', 'urgent']])
  expect(read.mock.calls).toEqual([['codex'], ['antigravity']])
})

it('does not report a refill or low alert after the source is rebound while reading', async () => {
  const { read, props, onAlert, onAccount, rerender, off } = setup()
  let resolve!: (s: Snapshot) => void
  read.mockImplementationOnce(() => new Promise(done => { resolve = done }))
  await click('启用查询')
  props.pets[0]!.generation++
  rerender(<QuotaPanel {...props} />)
  await act(async () => resolve(snapshot(4)))
  expect(onAlert).not.toHaveBeenCalled()
  expect(onAccount).not.toHaveBeenCalled()
  expect(off).toHaveBeenCalledOnce()
  expect(screen.queryByText('4%')).toBeNull()
})

it('passes only the most urgent crossed window to the alert and deduplicates a repeated push', async () => {
  const { push, shown, onAlert } = setup()
  await click('启用查询')
  const week = sample(7, { window: '7 天', resetAt: now + 6 * minute })
  const usage = snapshot(0, { items: [sample(18), week] })
  push(usage)
  push(usage)
  expect(onAlert.mock.calls).toEqual([['codex', 'urgent']])
  expect(shown).toHaveBeenCalledWith(week)
  expect(screen.getByText('18%')).toBeTruthy()
  expect(screen.getByText('7%')).toBeTruthy()
})

it('saves a count threshold per item but never the measured balance', async () => {
  const usage = snapshot(0, { items: [sample(17, { group: '模拟模型组', unit: 'count' })] })
  const first = setup()
  first.read.mockResolvedValueOnce(usage)
  await click('启用查询')
  fireEvent.click(screen.getByText('设置提醒阈值'))
  fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '20' } })
  fireEvent.click(screen.getByText('保存'))
  first.unmount()
  const second = setup()
  second.read.mockResolvedValueOnce(usage)
  await click('启用查询')
  expect(second.onAlert.mock.calls).toEqual([['codex', 'low']])
  expect(screen.getByText('剩余不超过 20 次时提醒')).toBeTruthy()
  expect(Object.values(localStorage)).toContain('20')
  expect(Object.values(localStorage)).not.toContain('17')
  expect(JSON.stringify(localStorage)).not.toContain('模拟模型组')
})

it('serializes rapid stop and re-enable without applying the old result to the new connection', async () => {
  const { read, onAlert } = setup()
  let resolve!: (s: Snapshot) => void
  read.mockImplementationOnce(() => new Promise(done => { resolve = done }))
  await click('启用查询')
  await click('停用')
  await click('启用查询')
  expect(read).toHaveBeenCalledOnce()
  await act(async () => resolve(snapshot(2)))
  expect(read).toHaveBeenCalledTimes(2)
  expect(onAlert).not.toHaveBeenCalled()
  expect(screen.getByText('35%')).toBeTruthy()
})

it('keeps quota permission failures separate from sign-out and clears a changed login immediately', async () => {
  const { props, read, onAccount, rerender } = setup()
  await click('启用查询')
  for (const error of ['restricted', 'unsupported']) {
    read.mockRejectedValueOnce(error)
    await click('刷新')
    expect(screen.queryByText('35%')).toBeNull()
    expect(onAccount).toHaveBeenCalledTimes(1)
  }
  await click('刷新')
  expect(screen.getByText('35%')).toBeTruthy()
  rerender(<QuotaPanel {...props} epochs={{ codex: 2, antigravity: 0 }} />)
  expect(screen.queryByText('35%')).toBeNull()
  expect(screen.getByText('启用查询')).toBeTruthy()
})

it('A20 keeps a single low warning across two simulated hours and a suspended timer', async () => {
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  const { read, onAlert, off, unmount } = setup()
  read.mockImplementation(async () => snapshot(8))
  await click('启用查询')
  await advance(60 * minute)
  expect(read).toHaveBeenCalledTimes(13)
  hidden.mockReturnValue(true)
  fireEvent(document, new Event('visibilitychange'))
  await advance(30 * minute)
  expect(read).toHaveBeenCalledTimes(13)
  hidden.mockReturnValue(false)
  fireEvent(document, new Event('visibilitychange'))
  await advance(30 * minute)
  expect(read).toHaveBeenCalledTimes(20)
  expect(onAlert).toHaveBeenCalledOnce()
  unmount()
  await advance(15 * minute)
  expect(read).toHaveBeenCalledTimes(20)
  expect(off).toHaveBeenCalledOnce()
})

it.each([
  ['subscriptionRequired', /当前登录无法读取 ChatGPT 订阅额度/],
  ['selectionMissing', /指定程序已失效/],
] as const)('clears the previous reading on %s', async (reason, message) => {
  const { read } = setup()
  await click('启用查询')
  expect(screen.getByText('35%')).toBeTruthy()
  read.mockRejectedValueOnce(reason)
  await click('刷新')
  expect(screen.getByText(message)).toBeTruthy()
  expect(screen.queryByText('35%')).toBeNull()
})
