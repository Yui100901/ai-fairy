// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { defaultCapabilityFlags } from '../src/solo/capabilities'
import { LinkPanel } from '../src/solo/LinkPanel'
import { granted, useLinks, type Change, type Links, type Surface } from '../src/solo/links'
import type { Profile } from '../src/profiles/model'
import { project } from '../src/panels/quota/petQuota'
import { WorkBoard } from '../src/work/model'
import type { Update } from '../src/work/client'
import type { Reaction } from '../src/pet/reactions'

const { invoke, react } = vi.hoisted(() => ({
  invoke: vi.fn<(command: string, args?: { revision?: number; change?: Change; grant?: number; stream?: { onmessage: (update: Update) => void } }) => Promise<unknown>>(),
  react: vi.fn<(_pet: Profile, effect?: Reaction) => void>(),
}))
vi.mock('@tauri-apps/api/core', async original => ({ ...(await original<object>()), invoke,
  Channel: class { constructor(readonly onmessage: (msg: Update) => void) {} },
}))
vi.mock('../src/pet/reactions', () => ({ useReactionDisplay: react }))
const fresh = (): Surface => ({ reading: false, quota: null, fault: null, work: null })
function initial(): Links {
  return {
    revision: 1, enabled: defaultCapabilityFlags(),
    offered: { follow: true, autostart: true, quota: true, work: true, chat: true },
    mode: 'manual', provider: 'unbound', selected: false, login: 'off', code: null,
    runtime: null, source: null, surface: fresh(),
  }
}
afterEach(() => { cleanup(); vi.useRealTimers(); invoke.mockReset(); react.mockReset() })
const click = async (item: HTMLElement) => act(async () => { fireEvent.click(item) })

it('changes only the selected permission and never scans or reads a source on initial open', async () => {
  const links = initial()
  invoke.mockImplementation(async (cmd, data) => {
    if (cmd === 'solo_link') {
      expect(data?.revision).toBe(links.revision)
      const next = data!.change!
      links.revision++
      if (next.type === 'follow') {
        links.mode = next.mode
        links.provider = next.provider
        links.enabled.follow = next.mode !== 'manual'
      } else if (next.type === 'work') {
        links.runtime = next.runtime
        links.code = next.runtime ? 'this-session' : null
        links.enabled.work = !!next.runtime
      } else if (next.type === 'quota') {
        links.source = next.source
        links.enabled.quota = !!next.source
      } else if (next.type === 'chat' || next.type === 'autostart') links.enabled[next.type] = next.enabled
      else throw Error('unexpected dialog')
    } else if (cmd !== 'solo_links') throw Error('unexpected query')
    return structuredClone(links)
  })
  await act(async () => { render(<LinkPanel />) })
  expect(invoke.mock.calls.map(([cmd]) => cmd)).toEqual(['solo_links'])
  expect(screen.getAllByRole('checkbox').every(c => !(c as HTMLInputElement).checked)).toBe(true)
  await click(screen.getByText('常驻'))
  expect(links.provider).toBe('unbound')
  await click(screen.getByText('手动'))
  fireEvent.change(screen.getByLabelText('关联程序'), { target: { value: 'antigravity' } })
  await click(screen.getByText('允许跟随'))
  expect(links.provider).toBe('antigravity')
  await click(screen.getByText('手动'))
  for (const [label, name] of [
    ['登录系统时启动本只', 'autostart'], ['启用聊天、记忆与语音设置', 'chat'],
    ['允许读取所选额度', 'quota'], ['接收工作状态', 'work'],
  ] as const) {
    await click(screen.getByLabelText(label))
    expect(links.enabled).toEqual({ ...defaultCapabilityFlags(), [name]: true })
    expect(granted(links, name)).toBe(true)
    if (name === 'work') expect(screen.getByText('this-session')).toBeTruthy()
    await click(screen.getByLabelText(label))
    expect(links.enabled).toEqual(defaultCapabilityFlags())
    expect(screen.queryByText('this-session')).toBeNull()
  }
  expect(invoke.mock.calls.every(([cmd]) => cmd === 'solo_link' || cmd === 'solo_links')).toBe(true)
})

it('requires an explicit repair after a move and leaves unrelated grants alone', async () => {
  const state = { ...initial(), login: 'moved' }
  invoke.mockResolvedValue(state)
  await act(async () => { render(<LinkPanel />) })
  expect(invoke).toHaveBeenCalledTimes(1)
  await click(screen.getByText('按当前位置修复'))
  expect(invoke).toHaveBeenLastCalledWith('solo_link', { revision: 1, change: { type: 'autostart', enabled: true, repair: true } })
})

it('keeps zero, unknown and timeouts distinct, and never publishes a stale account', async () => {
  const links = initial()
  links.enabled.quota = true
  links.source = 'codex'
  const snapshot = (remaining: number | null) => ({
    runtime: 'codex' as const, accountRef: null, observedAt: Date.now(),
    items: [{ id: 'codex/primary', group: 'none', window: '5 小时', unit: 'percent' as const, remaining, resetAt: null }],
  })
  invoke.mockResolvedValue(links)
  const view = render(<LinkPanel />)
  await act(async () => {})
  expect(screen.getByText('尚未读取')).toBeTruthy()
  await click(screen.getByText('读取一次'))
  expect(invoke).toHaveBeenLastCalledWith('solo_quota', { revision: 1 })
  view.rerender(<LinkPanel surface={{ ...fresh(), quota: snapshot(0) }} />)
  expect(screen.getByRole('status').textContent).toContain('0%')
  expect(project({ busy: false, snapshot: snapshot(0) })[0]?.value).toBe('0%')
  view.rerender(<LinkPanel surface={{ ...fresh(), reading: true }} />)
  expect(screen.getByRole('status').textContent).not.toContain('0%')
  view.rerender(<LinkPanel surface={{ ...fresh(), quota: snapshot(null) }} />)
  expect(screen.getByRole('status').textContent).toContain('未知')
  expect(project({ busy: false, snapshot: snapshot(null) })).toEqual([])
  view.rerender(<LinkPanel surface={{ ...fresh(), fault: 'timeout' }} />)
  expect(screen.getByRole('status').textContent).toContain('超时')
  view.rerender(<LinkPanel surface={{ ...fresh(), quota: snapshot(77) }} />)
  expect(screen.getByRole('status').textContent).toContain('77%')
})

it('watches one granted work inbox, deduplicates completion and stops immediately on revocation', async () => {
  vi.useFakeTimers()
  const pet = { id: 'pet-' + 'a'.repeat(32), revision: 1 } as Profile
  const work = { runtime: 'codex', generation: 12 } as const
  const batch = { task: 1, at: Date.now(), kind: 'begin' }
  const done = { ...batch, at: batch.at + 1000, kind: 'done' }
  const board = new WorkBoard(batch.at)
  let push!: (event: Update) => void
  invoke.mockImplementation(async (name, args) => {
    if (name !== 'solo_work') return
    push = args!.stream!.onmessage
    board.accept([batch], Date.now())
    push({ version: 1, phases: [], snapshot: board.snapshot(Date.now()) })
  })
  const hook = renderHook((live: Surface) => useLinks(pet, live, true), { initialProps: fresh() })
  await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
  expect(invoke).not.toHaveBeenCalled()
  batch.at = Date.now()
  done.at = batch.at + 1000
  await act(async () => { hook.rerender({ ...fresh(), work }) })
  expect(invoke).toHaveBeenCalledWith('solo_work', { grant: 12, consumer: expect.any(String), stream: expect.anything() })
  expect(react.mock.calls.at(-1)?.[1]?.action).toBe('work-thinking')
  await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
  board.accept([done], Date.now())
  const event = { version: 2, phases: [], snapshot: board.snapshot(Date.now()), resultAt: done.at }
  act(() => push(event))
  const effect = react.mock.calls.at(-1)?.[1]
  expect(effect?.action).toBe('work-done')
  act(() => push(event))
  await act(async () => { await vi.advanceTimersByTimeAsync(2000) })
  expect(react.mock.calls.at(-1)?.[1]).toBe(effect)
  hook.rerender(fresh())
  expect(invoke).toHaveBeenCalledWith('solo_work_unwatch', { grant: 12, consumer: expect.any(String) })
  act(() => push({ ...event, version: 3 }))
  const count = invoke.mock.calls.length
  await act(async () => { await vi.advanceTimersByTimeAsync(180000) })
  expect(invoke).toHaveBeenCalledTimes(count)
  expect(react.mock.calls.at(-1)?.[1]).toBeUndefined()
})

it('resumes the same solo grant on a new document and ignores stale callbacks from the old view', async () => {
  const pet = { id: 'pet-' + 'b'.repeat(32), revision: 1 } as Profile
  const live = { ...fresh(), work: { runtime: 'codex' as const, generation: 12 } }
  const streams: ((update: Update) => void)[] = []
  const at = Date.now()
  const board = new WorkBoard(at)
  board.accept([{ task: 1, at, kind: 'waiting' }], at)
  const initial = { version: 5, phases: [], snapshot: board.snapshot(at) }
  invoke.mockImplementation(async (name, args) => {
    if (name !== 'solo_work') return
    const push = args!.stream!.onmessage
    streams.push(push)
    push(initial)
  })
  const first = renderHook(() => useLinks(pet, live, true))
  await act(async () => {})
  expect(react.mock.calls.at(-1)?.[1]?.action).toBe('work-waiting')
  act(() => { window.dispatchEvent(new Event('pagehide')) })
  first.unmount()
  renderHook(() => useLinks(pet, live, true))
  await act(async () => {})
  expect(invoke.mock.calls.map(([name, args]) => [name, args?.grant])).toEqual([
    ['solo_work', 12], ['solo_work_unwatch', 12], ['solo_work', 12],
  ])
  expect(react.mock.calls.at(-1)?.[1]?.action).toBe('work-waiting')
  act(() => streams[0]!({ ...initial, version: 6, closed: true }))
  expect(react.mock.calls.at(-1)?.[1]?.action).toBe('work-waiting')
  board.accept([{ task: 1, at, kind: 'done' }], at)
  act(() => streams[1]!({ version: 6, phases: [], snapshot: board.snapshot(at) }))
  expect(react.mock.calls.at(-1)?.[1]?.action).toBe('work-done')
})
