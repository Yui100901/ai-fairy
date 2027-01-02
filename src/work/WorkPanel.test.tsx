// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { demoAction, openDemo } from '../../tests/demoHelpers'
import { mkdirSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mark } from '../../scripts/work-signal.mjs'
import { FloatingPet, Workbench } from '../App'
import { builtinSnapshot } from '../appearance/catalog'
import { pets, type PetId } from '../preview/model'
import { defaults, type Profile } from '../profiles/model'
import { useWork, WorkDemo, WorkPanel, WorkTarget, type WorkApi } from './WorkPanel'

import { WorkBoard } from './model'
import type { Update } from './client'

const invoke = vi.hoisted(() => vi.fn())
vi.mock('@tauri-apps/api/core', () => ({
  isTauri: () => true, invoke,
  Channel: class { constructor(readonly onmessage: (msg: Update) => void) {} },
}))

const t = 1_800_000_000_000
function fixture(code = 'lease') {
  const board = new WorkBoard(t)
  let deliver: (update: Update) => void = () => {}
  let version = 0
  const api = {
    open: vi.fn<WorkApi['open']>(async () => ({ code, lease: code + '-token' })),
    watch: vi.fn<WorkApi['watch']>(async (_, __, receive) => {
      deliver = receive
      receive({ version: ++version, snapshot: board.snapshot(Date.now()), phases: [] })
    }),
    unwatch: vi.fn<WorkApi['unwatch']>(async () => {}),
    close: vi.fn<WorkApi['close']>(async () => {}),
  }
  function push(batch: unknown[] = [], closed = false) {
    const now = Date.now()
    board.accept(batch, now)
    const snapshot = board.snapshot(now)
    const resultAt = snapshot.phase ? board.takeResultAt(snapshot.phase, now) : undefined
    deliver({ version: ++version, snapshot, phases: board.takePhases(), resultAt, closed })
  }
  function native() {
    invoke.mockImplementation(async (cmd, args) => {
      if (cmd === 'open_work') return api.open(args)
      if (cmd === 'watch_work') return api.watch(args.lease, args.consumer, args.stream.onmessage)
      if (cmd === 'unwatch_work') return api.unwatch(args.lease, args.consumer)
      if (cmd === 'close_work') return api.close(args.lease)
      throw Error('Unexpected IPC ' + cmd)
    })
  }
  return { api, push, native }
}
beforeEach(() => {
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) { this.open = true },
    close(this: HTMLDialogElement) { this.open = false },
  })
  vi.useFakeTimers()
  vi.setSystemTime(t)
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  invoke.mockReset()
  vi.restoreAllMocks()
})

const card = (name = '小白') => within(screen.getByRole('article', { name }))
const tab = (name: string) => fireEvent.click(screen.getByRole('tab', { name }))
const edit = (name = '小白') => {
  fireEvent.click(card(name).getByRole('button', { name: '设置' + name }))
  tab('互动')
  expect(screen.getByRole('tab', { name: '用户互动', selected: true })).toBeTruthy()
  expect(screen.queryByText('工作状态联动')).toBeNull()
  tab('工作联动')
}
const close = () => fireEvent.click(screen.getByLabelText('关闭设置'))

function Controls({ pets, api, change, epochs = {}, id = 'codex' }: {
  pets: Profile[]; api: WorkApi; change: () => void; epochs?: Partial<Record<PetId, number>>; id?: PetId
}) {
  const work = useWork()
  return <>
    <WorkPanel pets={pets} epochs={epochs} api={api} change={change} demo={work.demo} target={work.target} />
    <WorkTarget id={id} setTarget={work.setTarget} />
    <WorkDemo pets={pets.slice(0, 1)} demo={work.demo} />
  </>
}

const row = () => within(screen.getByRole('region', { name: '小白 工作状态' }))
const toggle = () => fireEvent.click(row().getByRole('checkbox', { name: '小白 工作状态联动' }))
const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })

it('creates only empty markers from static event names and never recreates a closed inbox', () => {
  const code = randomUUID().replaceAll('-', '').slice(0, 22)
  const dir = join(tmpdir(), 'ai-fairy-work-' + code)
  mkdirSync(dir, { mode: 0o700 })
  try {
    const active = join(dir, '.active')
    expect(mark([code, '1', 'busy'])).toBe(false)
    writeFileSync(active, 'not empty')
    expect(mark([code, '1', 'busy'])).toBe(false)
    writeFileSync(active, '')
    // File timestamps use the real clock even when the WebView clock is mocked.
    utimesSync(active, new Date(t), new Date(t - 60_000))
    expect(mark([code, '1', 'busy'])).toBe(false)
    utimesSync(active, new Date(t), new Date(t))
    expect(mark([code, '1', 'codex:waitingOnApproval'])).toBe(true)
    expect(mark([code, '1', 'codex:waitingOnApproval'])).toBe(false)
    expect(mark([code, '2', 'agy:PreToolUse'])).toBe(true)
    expect(mark([code, '2', 'agy:Stop', 'extra'])).toBe(false)
    expect(mark([code, '2', 'unknown'])).toBe(false)
    expect(mark([code, 'task-name', 'done'])).toBe(false)
    rmSync(active)
    expect(mark([code, '1', 'busy'])).toBe(false)
    const names = readdirSync(dir).sort()
    expect(names).toEqual(['1.1800000000000.c-wait.fairy', '2.1800000000000.a-tool.fairy'])
    expect(names.every(name => statSync(join(dir, name)).size === 0)).toBe(true)
  } finally { rmSync(dir, { recursive: true }) }
  expect(mark([code, '1', 'failed'])).toBe(false)
})

it('distinguishes opt-in, waiting for source and receipt, with no approval or inference calls', async () => {
  const errors = vi.spyOn(console, 'error')
  const bridge = fixture()
  bridge.native()
  render(<Workbench />)
  fireEvent.click(screen.getByRole('tab', { name: '提醒设置' }))
  expect(screen.queryByText('工作状态联动')).toBeNull()
  fireEvent.click(screen.getByRole('tab', { name: '我的精灵' }))
  edit()
  expect(screen.queryByLabelText('星星 工作状态')).toBeNull()
  expect(invoke).not.toHaveBeenCalled()
  await act(async () => { toggle() })
  expect(row().getByRole('status').textContent).toContain('等待事件')
  tab('用户互动')
  expect(screen.queryByText('lease')).toBeNull()
  expect(screen.queryByLabelText('小白 工作状态联动')).toBeNull()
  await tick(1000)
  act(() => bridge.push([
    { task: 1, at: t, kind: 'done' }, { task: 2, at: t, kind: 'waiting' },
    { task: 3, at: t, kind: 'failed', text: 'RAW_CONTENT' },
  ]))
  tab('工作联动')
  expect(row().getByRole('status').textContent).toContain('已收到本地状态 · 等待')
  tab('基础设置')
  tab('互动')
  expect(screen.getByRole('tab', { name: '工作联动', selected: true })).toBeTruthy()
  expect(row().getByText('lease')).toBeTruthy()
  expect(invoke.mock.calls.map(([command]) => command)).toEqual(['open_work', 'watch_work'])
  close()
  expect(screen.queryByText('lease')).toBeNull()
  expect(card().getByRole('status').textContent).toContain('请到原应用查看')
  expect(card('星星').getByRole('status').textContent).toBe('')
  expect(document.body.textContent).not.toContain('RAW_CONTENT')
  edit('星星')
  expect(screen.queryByLabelText('小白 工作状态')).toBeNull()
  expect(screen.queryByText('lease')).toBeNull()
  await tick(1000)
  close()
  edit()
  expect(row().getByText('lease')).toBeTruthy()
  toggle()
  close()
  await act(async () => bridge.push([{ task: 2, at: t + 2000, kind: 'failed' }]))
  await tick(120_000)
  expect(card().getByRole('status').textContent).toBe('')
  expect(invoke.mock.calls.map(([command]) => command)).toEqual([
    'open_work', 'watch_work', 'unwatch_work', 'close_work',
  ])
  expect(invoke).toHaveBeenCalledWith('open_work', { petId: 'codex', generation: 1, runtime: 'codex' })
  expect(JSON.stringify([localStorage, errors.mock.calls, invoke.mock.calls])).not.toContain('RAW_CONTENT')
})

it('retires the active channel on a saved runtime change made outside the work subtab', async () => {
  fixture().native()
  render(<Workbench />)
  edit()
  await act(async () => { toggle() })
  tab('用户互动')
  fireEvent.click(within(screen.getByRole('dialog', { name: '精灵设置' })).getByRole('tab', { name: '对话设置' }))
  fireEvent.change(screen.getByLabelText('对话程序'), { target: { value: 'antigravity' } })
  expect(invoke).not.toHaveBeenCalledWith('close_work', { lease: 'lease-token' })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '保存' })) })
  expect(invoke).toHaveBeenCalledWith('close_work', { lease: 'lease-token' })
  edit()
  expect((screen.getByLabelText('小白 工作状态联动') as HTMLInputElement).checked).toBe(false)
  expect(screen.queryByText('lease')).toBeNull()
  await tick(3000)
  expect(invoke.mock.calls.map(([command]) => command)).toEqual(['open_work', 'watch_work', 'unwatch_work', 'close_work'])
})

it('revokes a delayed open and clears a live task on rebind or account epoch change', async () => {
  let finish!: (handle: Awaited<ReturnType<WorkApi['open']>>) => void
  const { api, push } = fixture()
  api.open.mockImplementationOnce(() => new Promise(done => { finish = done }))
  const change = vi.fn()
  const props = { api, change, pets: defaults().pets, epochs: {} }
  const ui = render(<Controls {...props} />)
  toggle()
  const pets = props.pets.map(p => ({ ...p, generation: 2 }))
  ui.rerender(<Controls {...props} pets={pets} />)
  await act(async () => finish({ code: 'hidden', lease: 'old' }))
  expect(api.close).toHaveBeenCalledWith('old')
  expect(api.watch).not.toHaveBeenCalled()
  api.open.mockResolvedValueOnce({ code: 'new-code', lease: 'new' })
  await act(async () => { toggle() })
  act(() => push([{ task: 1, kind: 'busy', at: t }]))
  expect(change).toHaveBeenLastCalledWith('codex', 'busy')
  ui.rerender(<Controls {...props} pets={pets} epochs={{ codex: 2 }} />)
  expect(change).toHaveBeenLastCalledWith('codex')
  await tick(0)
  expect(api.close).toHaveBeenCalledWith('new')
  expect((screen.getByLabelText('小白 工作状态联动') as HTMLInputElement).checked).toBe(false)
})

it('keeps same-name controls and access codes isolated, and retires an inactive pet without its editor', async () => {
  const pets = defaults().pets.map(pet => ({ ...pet, name: '星' }))
  const { api } = fixture('first-code')
  const change = vi.fn()
  const ui = render(<Controls pets={pets} api={api} change={change} />)
  await act(async () => { fireEvent.click(screen.getByLabelText('星 · codex 工作状态联动')) })
  expect(screen.getByText('first-code')).toBeTruthy()
  ui.rerender(<Controls pets={pets} api={api} change={change} id="antigravity" />)
  expect(screen.queryByText('first-code')).toBeNull()
  expect((screen.getByLabelText('星 · antigravity 工作状态联动') as HTMLInputElement).checked).toBe(false)
  expect(api.close).not.toHaveBeenCalled()
  await tick(1000)
  expect(api.watch).toHaveBeenCalledOnce()
  const disabled = pets.map(pet => pet.id === 'codex' ? { ...pet, enabled: false } : pet)
  ui.rerender(<Controls pets={disabled} api={api} change={change} id="antigravity" />)
  await tick(0)
  expect(api.close).toHaveBeenCalledExactlyOnceWith('first-code-token')
  await tick(3000)
  expect(api.watch).toHaveBeenCalledOnce()
  ui.rerender(<Controls pets={pets} api={api} change={change} />)
  expect((screen.getByLabelText('星 · codex 工作状态联动') as HTMLInputElement).checked).toBe(false)
  expect(api.open).toHaveBeenCalledOnce()
})

it('simulates a shared task only for an opted-in cast and revokes access on disable or rebind', async () => {
  const roster = defaults().pets
  function Harness({ count = 2, epoch = 0, disabled = false, other = false }) {
    const work = useWork()
    return <>
      <WorkPanel pets={roster} epochs={{ codex: epoch }} change={work.change} demo={work.demo} target={work.target} />
      <WorkTarget id={roster[other ? 1 : 0]!.id} setTarget={work.setTarget} />
      <WorkDemo pets={roster.slice(0, count)} demo={work.demo} disabled={disabled} />
    </>
  }
  const ui = render(<Harness />)
  expect(screen.getByText(/设置 → 互动 → 工作联动/)).toBeTruthy()
  const task = screen.getByLabelText('模拟任务') as HTMLSelectElement
  const busy = screen.getByRole('button', { name: '忙碌' }) as HTMLButtonElement
  const other = () => within(screen.getByLabelText('星星 工作状态')).getByRole('status')
  expect(task.disabled).toBe(true)
  fireEvent.change(screen.getByLabelText('小白 状态来源'), { target: { value: 'demo' } })
  toggle()
  expect(busy.disabled).toBe(true)
  fireEvent.click(busy)
  expect(row().getByRole('status').textContent).toContain('待机')
  ui.rerender(<Harness other />)
  expect(screen.queryByLabelText('小白 工作状态')).toBeNull()
  fireEvent.change(screen.getByLabelText('星星 状态来源'), { target: { value: 'demo' } })
  fireEvent.click(screen.getByLabelText('星星 工作状态联动'))
  expect(task.disabled).toBe(false)
  fireEvent.click(busy)
  expect(other().textContent).toContain('模拟状态 · 忙碌')
  ui.rerender(<Harness count={1} />)
  expect(row().getByRole('status').textContent).toContain('模拟状态 · 忙碌')
  fireEvent.change(task, { target: { value: '2' } })
  fireEvent.click(screen.getByRole('button', { name: '等待' }))
  expect(row().getByRole('status').textContent).toContain('模拟状态 · 等待')
  ui.rerender(<Harness count={1} other />)
  expect(other().textContent).toContain('模拟状态 · 忙碌')
  ui.rerender(<Harness count={1} />)
  await tick(1)
  fireEvent.click(screen.getByRole('button', { name: '完成' }))
  expect(row().getByRole('status').textContent).toContain('模拟状态 · 忙碌')
  ui.rerender(<Harness disabled />)
  expect(busy.disabled).toBe(true)
  ui.rerender(<Harness count={0} />)
  expect(busy.disabled).toBe(true)
  ui.rerender(<Harness />)
  expect(busy.disabled).toBe(false)
  toggle()
  expect(busy.disabled).toBe(true)
  toggle()
  expect(busy.disabled).toBe(false)
  ui.rerender(<Harness epoch={1} />)
  expect(busy.disabled).toBe(true)
  expect(row().queryByRole('status')).toBeNull()
  ui.rerender(<Harness epoch={1} other />)
  expect(other().textContent).toContain('模拟状态 · 忙碌')
  expect(invoke).not.toHaveBeenCalled()
})

it('keeps simulated results in the selected cast and preserves invitations from real work', async () => {
  const change = vi.fn()
  const { api, push } = fixture()
  render(<Controls pets={defaults().pets} api={api} change={change} />)
  const source = screen.getByLabelText('小白 状态来源')
  fireEvent.change(source, { target: { value: 'demo' } })
  toggle()
  fireEvent.click(screen.getByRole('button', { name: '完成' }))
  expect(change).toHaveBeenLastCalledWith('codex', 'done')
  toggle()
  fireEvent.change(source, { target: { value: 'local' } })
  await act(async () => { toggle() })
  act(() => push([{ task: 1, kind: 'done', at: t }]))
  expect(change).toHaveBeenLastCalledWith('codex', 'done', true)
})

it('keeps a late terminal visible without replaying a stale invitation', async () => {
  const change = vi.fn()
  const { api, push } = fixture('private-channel')
  render(<Controls pets={defaults().pets} api={api} change={change} />)
  await act(async () => { toggle() })
  await tick(3001)
  change.mockClear()
  await act(async () => push([{ task: 23, at: t, kind: 'done' }]))
  expect(change.mock.calls).toEqual([['codex', 'done']])
  await tick(1499)
  act(() => push())
  expect(change).toHaveBeenLastCalledWith('codex', undefined)
  expect(api.close).not.toHaveBeenCalled()
})

it('never treats a live subscription as a simulation target', async () => {
  const { api } = fixture()
  render(<Controls pets={defaults().pets} api={api} change={vi.fn()} />)
  await act(async () => { toggle() })
  const busy = screen.getByRole('button', { name: '忙碌' }) as HTMLButtonElement
  expect(busy.disabled).toBe(true)
  fireEvent.click(busy)
  expect(row().getByRole('status').textContent).toContain('等待事件 · 待机')
  expect(api.open).toHaveBeenCalledOnce()
  expect(api.watch).toHaveBeenCalledOnce()
  expect(invoke).not.toHaveBeenCalled()
})

it('yields simulation to touch, drag and recording, then resumes only unexpired work', async () => {
  const channels = new Set<Bus>()
  vi.stubGlobal('CanvasRenderingContext2D', class {})
  const ctx = new Proxy({}, { get: () => () => ({ addColorStop() {} }) })
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx as CanvasRenderingContext2D)
  const messages: unknown[] = []
  class Bus {
    constructor(readonly name: string) { channels.add(this) }
    onmessage?: (event: MessageEvent) => void
    postMessage(data: unknown) {
      messages.push(data)
      for (const other of channels) {
        if (this !== other && this.name === other.name) other.onmessage?.(new MessageEvent('message', { data }))
      }
    }
    close() { channels.delete(this) }
  }
  vi.stubGlobal('BroadcastChannel', Bus)
  const host = {
    list: async () => ['codex' as const], show: vi.fn(), drag: vi.fn(async () => {}),
    watch: async () => vi.fn(),
  }
  const main = render(<Workbench host={host} />)
  const small = render(<FloatingPet pet={pets[0]} host={host} />)
  const pet = within(small.container)
  const message = () => pet.getByRole('status').textContent
  await act(async () => {})
  edit()
  fireEvent.change(screen.getByLabelText('小白 状态来源'), { target: { value: 'demo' } })
  toggle()
  expect(screen.queryByRole('button', { name: '忙碌' })).toBeNull()
  expect(row().getByRole('status').textContent).toContain('模拟状态')
  close()
  invoke.mockResolvedValueOnce(builtinSnapshot({ entry: 'demo' }))
  await act(async () => openDemo())
  expect(invoke).toHaveBeenCalledExactlyOnceWith('query_action_catalog', { filter: { entry: 'demo' } })
  invoke.mockClear()
  demoAction('忙碌')
  expect(message()).toBe('')
  expect(card().getByRole('status').textContent).toContain('工作进行中')
  fireEvent.click(screen.getByRole('checkbox', { name: '联动桌面' }))
  demoAction('忙碌')
  expect(message()).toContain('工作进行中')
  demoAction('摸摸头')
  expect(card().getByRole('status').textContent).toBe('再摸一下！')
  await tick(2500)
  expect(message()).toContain('工作进行中')
  fireEvent.contextMenu(pet.getByRole('main'))
  await act(async () => { fireEvent.mouseDown(pet.getByText('小白 · Codex'), { button: 0 }) })
  expect(message()).toBe('飞起来啦！')
  await tick(360)
  await tick(950)
  // Taking over the desktop retires the demo. Only a new request can replay it.
  expect(message()).toBe('')
  demoAction('忙碌')
  expect(message()).toContain('工作进行中')
  main.rerender(<Workbench host={host} recording />)
  expect(message()).toBe('')
  small.rerender(<FloatingPet pet={pets[0]} host={host} recording />)
  expect(message()).toBe('聆听中…')
  await tick(60_000)
  small.rerender(<FloatingPet pet={pets[0]} host={host} />)
  main.rerender(<Workbench host={host} />)
  expect(message()).toBe('')
  expect(JSON.stringify(messages)).not.toMatch(/"task"|accountRef|generation/)
  expect(invoke).not.toHaveBeenCalled()
})

it('uses only native expiry after sleep and never opens another stream on visibility changes', async () => {
  const { api, push } = fixture()
  const change = vi.fn()
  render(<Controls pets={defaults().pets} api={api} change={change} />)
  await act(async () => { toggle() })
  act(() => push([{ task: 1, kind: 'waiting', at: t }]))
  await tick(120_000)
  for (const event of ['focus', 'pageshow', 'visibilitychange'])
    fireEvent(event === 'visibilitychange' ? document : window, new Event(event))
  expect(change).toHaveBeenLastCalledWith('codex', 'waiting')
  expect(api.watch).toHaveBeenCalledOnce()
  act(() => push())
  expect(change).toHaveBeenLastCalledWith('codex', undefined)
  expect(row().getByRole('status').textContent).toContain('待机')
})

it('disables a disconnected source, releases the inbox and shows no raw error or retained cue', async () => {
  const { api, push } = fixture('source')
  const change = vi.fn()
  render(<Controls pets={defaults().pets} api={api} change={change} />)
  await act(async () => { toggle() })
  act(() => push([{ task: 1, kind: 'thinking', at: t }]))
  expect(change).toHaveBeenLastCalledWith('codex', 'thinking')
  await act(async () => push([], true))
  expect(api.close).toHaveBeenCalledExactlyOnceWith('source-token')
  expect(change).toHaveBeenLastCalledWith('codex')
  expect(row().getByRole('alert').textContent).toContain('已关闭')
  expect(document.body.textContent).not.toContain('RAW_PROVIDER_EXCEPTION')
  expect((screen.getByLabelText('小白 工作状态联动') as HTMLInputElement).checked).toBe(false)
})

it('uses the existing subscription across dashboard, settings and other tabs, then reports a lost bridge', async () => {
  const bridge = fixture('PRIVATE_LEASE')
  bridge.native()
  render(<Workbench />)
  tab('工作概览')
  expect(screen.getAllByText('未启用')).toHaveLength(2)
  const history = screen.getByLabelText('记录活动') as HTMLInputElement
  expect(history.checked).toBe(false)
  fireEvent.click(history)
  fireEvent.click(screen.getByRole('button', {name:'查看小白的工作联动'}))
  expect(screen.getByRole('tab',{name:'工作联动',selected:true})).toBeTruthy()
  await act(async () => toggle())
  close()
  expect(card().getByText('等待接入')).toBeTruthy()
  for (let i = 0; i < 3; i++) { tab('我的精灵'); tab('工作概览') }
  await tick(1000)
  act(() => bridge.push([{ task: 1, at: t + 950, kind: 'waiting' }, { task: 2, at: t + 999, kind: 'testing' }]))
  expect(card().getByText('有效任务 2')).toBeTruthy()
  expect(card().getByText('等待')).toBeTruthy()
  fireEvent.change(screen.getByLabelText('状态'),{target:{value:'waiting'}})
  expect(screen.getAllByRole('article')).toHaveLength(1)
  await tick(1000)
  act(() => bridge.push([{ task: 2, at: t + 1900, kind: 'done' }]))
  expect(card().getByText('有效任务 1')).toBeTruthy()
  expect(card().getByText(/本次接入已见完成 1/)).toBeTruthy()
  expect(screen.getAllByRole('row')).toHaveLength(2)
  await tick(1000)
  await act(async () => bridge.push([], true))
  expect(screen.queryByRole('article')).toBeNull()
  fireEvent.change(screen.getByLabelText('状态'),{target:{value:'error'}})
  expect(card().getByText('已断开')).toBeTruthy()
  expect(document.body.textContent).not.toContain('PRIVATE_LEASE')
  expect(invoke.mock.calls.filter(([command])=>command==='open_work')).toHaveLength(1)
  expect(bridge.api.watch).toHaveBeenCalledOnce()
  expect(bridge.api.unwatch).toHaveBeenCalledOnce()
  fireEvent.change(screen.getByLabelText('回顾来源'),{target:{value:'codex'}})
  fireEvent.click(screen.getByText('清除此来源'))
  expect(screen.queryByRole('table')).toBeNull()
  fireEvent.click(history)
})
