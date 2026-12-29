// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { defaults } from '../../profiles/model'
import { QuotaPanel } from './QuotaPanel'
import type { QuotaApi, Snapshot } from '../../quota/api'
import { historyFor, lifetime, remember } from '../../quota/history'

const id = 'acct-' + 'e'.repeat(64)
const other = 'acct-' + 'd'.repeat(64)
const poll = 5 * 60_000
const now = 1_800_000_000_000
const sample = (remaining = 51, accountRef: string | null = id, resetAt: number | null = null): Snapshot => ({
  runtime: 'codex', observedAt: Date.now(), accountRef,
  items: [{ id: 'codex/primary', group: 'private@example.test', window: '5 小时', remaining, unit: 'percent', resetAt }],
})
const advance = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
const click = async (name = '启用查询') => {
  fireEvent.click(screen.getByRole('button', { name }))
  await advance()
}

function setup() {
  const pets = defaults().pets.slice(0, 2)
  pets[1]!.runtime = 'codex'
  const read = vi.fn<QuotaApi['read']>(async () => sample())
  const off = vi.fn()
  const observe = vi.fn<Required<QuotaApi>['observe']>(async () => off)
  const props = { api: { read, observe }, pets, onAccount: vi.fn(), onAlert: vi.fn(() => true) }
  const ui = render(<QuotaPanel {...props} />)
  const notify = (kind: 'account' | 'limits' | 'disconnected', index = 0) => {
    act(() => observe.mock.calls[index]![0](kind))
  }
  return { ...ui, props, read, observe, notify, off }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(now)
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  localStorage.clear()
  vi.useRealTimers()
})

it('coalesces hints for two pets, revokes immediately and fences an old pending read', async () => {
  const { read, observe, notify, props, off } = setup()
  expect(observe).not.toHaveBeenCalled()
  await click()
  expect(observe).toHaveBeenCalledOnce()
  expect(read).toHaveBeenCalledOnce()
  let finish!: (s: Snapshot) => void
  read.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  for (let i = 0; i < 25; i++) notify('limits')
  await advance(400)
  expect(read).toHaveBeenCalledTimes(2)
  notify('account')
  expect(screen.queryByText('51%')).toBeNull()
  expect(localStorage.length).toBe(0)
  expect(props.onAccount).toHaveBeenLastCalledWith('codex', null)
  read.mockImplementationOnce(async () => sample(78, other))
  await act(async () => finish(sample(0)))
  await advance(400)
  expect(read).toHaveBeenCalledTimes(3)
  expect(screen.getByText('78%')).toBeTruthy()
  expect(props.onAlert).not.toHaveBeenCalled()
  expect(props.onAccount).toHaveBeenLastCalledWith('codex', other)
  await click('停用')
  notify('limits')
  await advance(poll)
  expect(read).toHaveBeenCalledTimes(3)
  expect(off).toHaveBeenCalledOnce()
  expect(localStorage.length).toBe(0)
})

it('suspends in the background, ignores callbacks from the old subscription and rechecks on resume', async () => {
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
  const { read, observe, notify, props, off, unmount } = setup()
  await click()
  expect(observe).not.toHaveBeenCalled()
  expect(read).not.toHaveBeenCalled()
  let finish!: (s: Snapshot) => void
  read.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  const visibility = (value: boolean) => {
    hidden.mockReturnValue(value)
    fireEvent(document, new Event('visibilitychange'))
  }
  visibility(false)
  await advance()
  visibility(true)
  expect(off).toHaveBeenCalledOnce()
  await advance(poll * 4)
  visibility(false)
  visibility(false)
  notify('account')
  await act(async () => finish(sample(0)))
  await advance(1)
  expect(observe).toHaveBeenCalledTimes(2)
  expect(read).toHaveBeenCalledTimes(2)
  expect(screen.getByText('51%')).toBeTruthy()
  expect(props.onAlert).not.toHaveBeenCalled()
  expect(props.onAccount).toHaveBeenCalledOnce()
  unmount()
  expect(off).toHaveBeenCalledTimes(2)
})

it('backs off after disconnect, without restarting the observer or firing on a burst', async () => {
  const { read, observe, notify } = setup()
  await click()
  notify('limits')
  notify('disconnected')
  notify('disconnected')
  notify('limits')
  expect(screen.getByText(/连接已断开/)).toBeTruthy()
  read.mockRejectedValueOnce('network')
  await advance(poll - 1)
  expect(read).toHaveBeenCalledOnce()
  await advance(2 * poll)
  expect(read).toHaveBeenCalledTimes(2)
  await advance(1)
  expect(read).toHaveBeenCalledTimes(3)
  expect(observe).toHaveBeenCalledOnce()
})

it('still polls and refreshes manually if the desktop cannot subscribe', async () => {
  const { read, observe } = setup()
  observe.mockRejectedValueOnce('unsupported')
  await click()
  await click('刷新')
  await advance(poll)
  expect(read).toHaveBeenCalledTimes(3)
})

it('caps immediate limits events from every replacement pipe, including events during reads', async () => {
  const { read, observe } = setup()
  read.mockImplementation(async () => {
    const hint = observe.mock.calls[0]![0]
    hint('limits')
    hint('limits')
    return sample()
  })
  await click()
  await advance(1_000)
  expect(read).toHaveBeenCalledTimes(2)
  await advance(14_000)
  expect(read).toHaveBeenCalledTimes(2)
  await advance(1_000)
  expect(read).toHaveBeenCalledTimes(3)
})

it('does not restore a previous identity for an anonymous login, even after a disconnect', async () => {
  remember(sample(8))
  const { read, notify, props } = setup()
  read.mockResolvedValueOnce(sample(73, null))
  await click()
  expect(screen.getByText('73%')).toBeTruthy()
  expect(localStorage.length).toBe(0)
  notify('disconnected')
  expect(screen.queryByText('73%')).toBeNull()
  read.mockRejectedValueOnce({ reason: 'timeout', accountRef: id })
  await click('刷新')
  expect(screen.queryByText('8%')).toBeNull()
  expect(props.onAlert).not.toHaveBeenCalled()
})

it('keeps two whitelisted windows only, never storing raw labels, account text or other providers', () => {
  const data = sample(11)
  const row = data.items[0]!
  data.items.push({ ...row, id: 'codex/secondary', window: '7 天', remaining: 0 },
    { ...row, id: 'secret-model' }, { ...row, window: 'secret-window' })
  remember({ ...data, runtime: 'antigravity' })
  expect(localStorage.length).toBe(0)
  remember(Object.assign(data, { response: 'private-response', message: 'private-message' }))
  expect(localStorage.length).toBe(1)
  const raw = Object.values(localStorage)[0]
  expect(raw.length).toBeLessThan(1024)
  expect(raw).not.toMatch(/private|secret|primary|secondary|@/)
  expect(historyFor(id)?.items.map(row => row.remaining)).toEqual([11, 0])
  for (const ref of [null, 'raw@example.test', id.slice(0, -1), id + 'a', 'acct-' + 'z'.repeat(64)]) {
    remember(sample(8, ref))
    expect(localStorage.length).toBe(0)
  }
})

it('restores history after restart only on a fresh confirmation, never as an alert or a reset', async () => {
  const first = setup()
  first.read.mockResolvedValueOnce(sample(8, id, now + 5))
  await click()
  first.unmount()
  await advance(500)
  const { read, props } = setup()
  expect(read).not.toHaveBeenCalled()
  expect(screen.queryByText('8%')).toBeNull()
  read.mockRejectedValueOnce('network')
  await click()
  expect(screen.queryByText('8%')).toBeNull()
  read.mockRejectedValueOnce({ reason: 'network', accountRef: id })
  await click('刷新')
  expect(screen.getByText('8%')).toBeTruthy()
  expect(screen.getByText(/网络暂不可用.*已过期/)).toBeTruthy()
  expect(screen.getByText(/重置时间已过/)).toBeTruthy()
  fireEvent(window, new Event('offline'))
  expect(screen.getByText(/设备已离线/)).toBeTruthy()
  read.mockRejectedValueOnce({ reason: 'timeout', accountRef: other })
  fireEvent(window, new Event('online'))
  await advance()
  expect(screen.queryByText('8%')).toBeNull()
  expect(historyFor(id)).toBeUndefined()
  expect(props.onAlert).not.toHaveBeenCalled()
})

it('clears persistent history after signed-out, rebind and source change even without another read', async () => {
  const { props, rerender, off, read } = setup()
  await click()
  read.mockRejectedValueOnce('signedOut')
  await click('刷新')
  expect(localStorage.length).toBe(0)
  await click('刷新')
  expect(localStorage.length).toBe(1)
  props.pets[0]!.generation++
  rerender(<QuotaPanel {...props} />)
  expect(off).toHaveBeenCalledOnce()
  expect(localStorage.length).toBe(0)
  await click()
  rerender(<QuotaPanel {...props} epochs={{ codex: 1 }} />)
  expect(off).toHaveBeenCalledTimes(2)
  expect(localStorage.length).toBe(0)
})

it('discards corrupt, future and expired data and still renders when storage is unavailable', async () => {
  remember(sample())
  const key = localStorage.key(0)!
  for (const raw of ['bad', 'x'.repeat(1200), JSON.stringify([id, now, [[0, 0, 101, null]]]),
    JSON.stringify([id, now + 1, [[0, 0, 12, null]]]), JSON.stringify([id, now, [[0, 0, 12, null, 'secret']]])]) {
    localStorage.setItem(key, raw)
    expect(historyFor(id)).toBeUndefined()
    expect(localStorage.length).toBe(0)
  }
  remember(sample())
  await advance(lifetime)
  expect(historyFor(id)).toBeUndefined()
  expect(localStorage.length).toBe(0)
  vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => { throw new Error('unavailable') })
  setup()
  await click()
  expect(screen.getByText('51%')).toBeTruthy()
})

it('does not carry the previous reading across a new pipe with no confirmed identity', async () => {
  const { read } = setup()
  await click()
  expect(screen.getByText('51%')).toBeTruthy()
  read.mockRejectedValueOnce('network')
  await click('刷新')
  expect(screen.queryByText('51%')).toBeNull()
  read.mockRejectedValueOnce({ reason: 'network', accountRef: other })
  await click('刷新')
  expect(screen.queryByText('51%')).toBeNull()
  expect(historyFor(id)).toBeUndefined()
})
