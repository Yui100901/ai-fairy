// @vitest-environment jsdom
// F15 replay at the Tauri boundary. Successful diagnostics below are fixtures,
// never compatibility evidence for an installed version or a real account.
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Workbench } from '../src/App'
import { desktop } from '../src/desktop'
import type { Report } from '../src/diagnostics/Diagnostics'
import type { ChatRequest } from '../src/panels/chat/api'
import type { Snapshot } from '../src/quota/api'
import type { Builtin } from '../src/preview/model'
import { appNames, defaults } from '../src/profiles/model'

type Listener = (event: { payload: unknown }) => void
const ipc = vi.hoisted(() => ({
  invoke: vi.fn(), listeners: new Map<string, Set<Listener>>(),
}))
vi.mock('@tauri-apps/api/core', () => ({
  isTauri: () => true, invoke: ipc.invoke,
  Channel: class { constructor(readonly onmessage: (text: string) => void) {} },
}))
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: vi.fn() }))
vi.mock('@tauri-apps/api/event', () => ({
  listen: async (name: string, listener: Listener) => {
    const set = ipc.listeners.get(name) ?? new Set<Listener>()
    ipc.listeners.set(name, set.add(listener))
    return () => set.delete(listener)
  },
}))

type Send = { request: ChatRequest; text: string; stream: { onmessage: (text: string) => void } }
type Turn = Send & { finish: () => void; fail: (reason: string) => void }
const start = 1_800_000_000_000
const effects: { id: Builtin; action: string; percent?: number }[] = []

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(start)
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) { this.open = true },
    close(this: HTMLDialogElement) { this.open = false },
  })
  vi.stubGlobal('BroadcastChannel', class {
    constructor(readonly name: string) {}
    postMessage(data: typeof effects[number]) {
      if (this.name === 'ai-fairy:reactions:v1') effects.push(data)
    }
    close() {}
  })
})

afterEach(() => {
  cleanup()
  ipc.invoke.mockReset()
  ipc.listeners.clear()
  effects.length = 0
  localStorage.clear()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

function replay() {
  const account: Record<Builtin, string | null> = {
    codex: 'acct-' + '0123456789abcdef'.repeat(4), antigravity: 'acct-fedcba9876543210', dsh: null,
  }
  const chat: Record<Builtin, Report['chat']> = { codex: 'ready', antigravity: 'ready', dsh: 'unverified' }
  const remaining = { codex: 60, antigravity: 72, dsh: null }
  const errors: Partial<Record<Builtin, string | { reason: 'network'; accountRef: string }>> = {}
  const turns: Turn[] = []
  function snapshot(runtime: Builtin): Snapshot {
    return { runtime, accountRef: account[runtime], observedAt: Date.now(), items: [{
      id: 'primary', group: 'FixtureGroup', window: '5h', unit: 'percent',
      remaining: remaining[runtime], resetAt: start + 3_600_000,
    }] }
  }
  ipc.invoke.mockImplementation(async (command: string, args) => {
    const id: Builtin = args?.runtime
    switch (command) {
      case 'get_profiles': return defaults()
      case 'house_close_mode': return 'tray'
      case 'desktop_life': return {
        config: { mode: 'off', revision: 0, reduced: false, memory: false, experimental: false,
          pauseUntil: 0, pets: {}, abilities: {}, exclusions: [] },
        storage: true, pairs: [],
      }
      case 'quota_sources': return ['codex', 'antigravity', 'claude', 'qwen', 'glm', 'zai']
      case 'get_follow_state': return { running: {}, autostart: false, fullscreen: false }
      case 'list_visible_pets': return ['codex', 'antigravity']
      case 'probe_runtime': return {
        cli: 'ready', version: 'fixture', transport: 'ready', quota: 'ready',
        accountRef: args.metadata ? account[id] : null,
        login: !args.metadata ? 'unknown' : id === 'codex' ? 'chatgpt' : 'signedIn',
        chat: args.metadata ? chat[id] : 'unverified',
      } satisfies Report
      case 'read_quota':
        if (['claude', 'qwen', 'glm', 'zai'].includes(id)) return { ...snapshot('codex'), runtime: id, accountRef: null }
        if (errors[id]) throw errors[id]
        return snapshot(id)
      case 'send_chat': return new Promise<void>((finish, fail) => {
        turns.push({ ...args, finish, fail })
      })
      case 'cancel_chat': return
      default: throw new Error('Unexpected command ' + command)
    }
  })
  return { account, chat, remaining, errors, turns, snapshot }
}

// Replay the earlier manual-query bridge for account, permission and stream races.
async function boot() {
  const ui = render(<Workbench host={{ ...desktop!, quota: { ...desktop!.quota!, sources: undefined }, welcome: false }} />)
  await act(async () => {})
  tab('对话设置')
  fireEvent.click(screen.getByText('本机 AI 检测'))
  return ui
}

function emit(name: string, payload: unknown) {
  act(() => {
    for (const listener of ipc.listeners.get(name) ?? []) listener({ payload })
  })
}

it('bridges the house preference, separate quit command and tray fallback notifications', async () => {
  const house = desktop!.house!
  ipc.invoke.mockResolvedValueOnce('tray').mockResolvedValue(undefined)
  expect(await house.closeMode()).toBe('tray')
  await house.setCloseMode('quit')
  await house.quit()
  expect(ipc.invoke.mock.calls).toEqual([
    ['house_close_mode'], ['set_house_close_mode', { mode: 'quit' }], ['quit_fairy'],
  ])
  const show = vi.fn()
  const stop = await house.watchCloseNotice(show)
  emit('house-close-notice', 'unexpected')
  emit('house-close-notice', 'minimized')
  emit('house-close-notice', 'visible')
  stop()
  emit('house-close-notice', 'visible')
  expect(show.mock.calls).toEqual([['minimized'], ['visible']])
})

// Scope repeated accessible queries to the active surface. A full-room role
// scan for every keystroke also walks unrelated diagnostics and settings.
const tab = (name: string) => {
  const nav = within(document.querySelector<HTMLElement>('[role="tablist"]')!)
  fireEvent.click(nav.getByText(name, { selector: '[role=tab]' }))
}
const chat = () => document.querySelector<HTMLElement>('dialog[open]')
async function click(name: string, root: HTMLElement = chat() ?? region('我的精灵')) {
  const scope = within(root)
  const button = scope.queryByText(name, { selector: 'button' }) ?? scope.getByRole('button', { name })
  await act(async () => { fireEvent.click(button) })
}
// A selected child tab can live in a hidden conversation page. Resolve the
// top-level selection through its own tab list, skipping all nested panels.
const region = (name: string) => within(document.querySelector<HTMLElement>('.workbench > [role="tabpanel"]:not([hidden])')!)
  .getByLabelText(name, { selector: 'section' })
const balance = (id: Builtin) => region(appNames[id] + ' 额度')
async function diagnose(id: Builtin) {
  const row = region(appNames[id] + ' 检测')
  await click('检测版本', row)
  await click('检测登录与额度', row)
}

const draft = () => within(chat()!).getByLabelText(/^写给/, { selector: 'textarea' }) as HTMLTextAreaElement
const write = (value: string) => fireEvent.change(draft(), { target: { value } })
const send = async (text: string) => { write(text); await click('发送') }
const history = () => within(chat()!).getByLabelText(/的聊天记录$/, { selector: '[role=log]' }).textContent
const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })

it('retires just the changed binding on quota account switch and logout during two streams', async () => {
  const { account, errors, snapshot, turns } = replay()
  await boot()
  expect(ipc.invoke.mock.calls.map(([name]) => name)).not.toContain('read_quota')
  await diagnose('codex')
  await diagnose('antigravity')
  tab('提醒设置')
  await click('启用查询', balance('codex'))
  await click('启用查询', balance('antigravity'))
  emit('open-chat', 'codex')
  await send('A-question')
  write('A-draft')
  emit('open-chat', 'antigravity')
  await send('B-question')
  write('B-draft')
  const a = turns[0]!
  const b = turns[1]!
  expect(a.request).toMatchObject({ petId: 'codex', runtime: 'codex', accountRef: account.codex })
  expect(b.request).toMatchObject({ petId: 'antigravity', runtime: 'antigravity', accountRef: account.antigravity })
  act(() => {
    b.stream.onmessage('B-')
    a.stream.onmessage('A-partial')
  })
  await tick(1)
  account.codex = 'acct-aaaaaaaaaaaaaaaa'
  emit('quota-updated', snapshot('codex'))
  expect(ipc.invoke).toHaveBeenCalledWith('cancel_chat', { request: a.request })
  expect(ipc.invoke).not.toHaveBeenCalledWith('cancel_chat', { request: b.request })
  await act(async () => {
    a.stream.onmessage('A-late')
    a.finish()
    b.stream.onmessage('answer')
    b.finish()
  })
  expect(history()).toContain('B-answer')
  expect(history()).not.toContain('A-')
  expect(draft().value).toBe('B-draft')
  emit('open-chat', 'codex')
  expect(draft().value).toBe('')
  expect(history()).not.toContain('A-')
  await send('blocked')
  expect(turns).toHaveLength(2)
  await click('重新检测')
  await diagnose('codex')
  tab('我的精灵')
  await click('和小白聊天')
  await send('new-account')
  expect(turns[2]!.request.accountRef).toBe(account.codex)
  await click('关闭对话')
  errors.codex = 'signedOut'
  tab('提醒设置')
  await click('刷新', balance('codex'))
  expect(ipc.invoke).toHaveBeenCalledWith('cancel_chat', { request: turns[2]!.request })
  expect(balance('codex').textContent).not.toContain('60%')
  emit('open-chat', 'codex')
  expect(history()).not.toContain('new-account')
  await send('blocked-after-logout')
  expect(turns).toHaveLength(3)
  emit('open-chat', 'antigravity')
  expect(history()).toContain('B-answer')
  expect(draft().value).toBe('B-draft')
})

it('requires manual retry after disconnect and gates an unknown upgrade independently of quota', async () => {
  const { turns, chat } = replay()
  await boot()
  await diagnose('antigravity')
  await diagnose('codex')
  tab('提醒设置')
  await click('启用查询', balance('antigravity'))
  tab('我的精灵')
  await click('和星星聊天')
  await send('B-first')
  await act(async () => { turns[0]!.fail('disconnected') })
  expect(history()).toContain('连接已断开')
  emit('open-chat', 'codex')
  await send('A-still-live')
  await act(async () => {
    turns[1]!.stream.onmessage('A-ok')
    turns[1]!.finish()
  })
  await tick(300_000)
  expect(turns).toHaveLength(2)
  emit('open-chat', 'antigravity')
  await click('重试')
  expect(turns[2]!.request.requestId).not.toBe(turns[0]!.request.requestId)
  expect(turns[2]!.text).toBe('B-first')
  await act(async () => {
    turns[0]!.stream.onmessage('late')
    turns[2]!.stream.onmessage('B-ok')
    turns[2]!.finish()
  })
  expect(history()).toContain('B-ok')
  expect(history()).not.toContain('late')
  await click('关闭对话')
  chat.antigravity = 'unverified'
  tab('对话设置')
  await diagnose('antigravity')
  tab('提醒设置')
  await click('刷新', balance('antigravity'))
  expect(balance('antigravity').textContent).toContain('72%')
  tab('我的精灵')
  await click('和星星聊天')
  await send('blocked-on-upgrade')
  expect(turns).toHaveLength(3)
  expect(screen.getByText(/当前版本仅支持陪伴或查额/)).toBeTruthy()
  emit('open-chat', 'codex')
  expect(history()).toContain('A-ok')
  await send('A-followup')
  await click('停止回复')
  expect(ipc.invoke).toHaveBeenCalledWith('cancel_chat', { request: turns[3]!.request })
})

it('defers alerts while chatting, survives network loss and restarts without replaying prompts or alerts', async () => {
  const { remaining, errors, turns, snapshot, account } = replay()
  const ui = await boot()
  await diagnose('codex')
  tab('提醒设置')
  await click('启用查询', balance('codex'))
  tab('我的精灵')
  await click('和小白聊天')
  await send('private-question')
  remaining.codex = 8
  emit('quota-updated', snapshot('codex'))
  const urgent = () => effects.filter(e => e.action === 'urgent')
  expect(urgent()).toHaveLength(0)
  await act(async () => { turns[0]!.fail('network') })
  expect(draft().value).toBe('private-question')
  await click('关闭对话')
  await tick(300_000)
  expect(urgent()).toEqual([{ id: 'codex', revision: 0, action: 'urgent', percent: 8 }])
  expect(screen.getByRole('article', { name: '小白' }).textContent).toContain('额度还剩 8%')
  // The current App Server verified the same account before losing its connection.
  errors.codex = { reason: 'network', accountRef: account.codex! }
  await tick(300_000)
  tab('提醒设置')
  expect(balance('codex').textContent).toMatch(/已过期.*8%/)
  expect(turns).toHaveLength(1)
  ui.unmount()
  expect([...ipc.listeners.values()].every(set => !set.size)).toBe(true)
  expect(JSON.stringify([localStorage, sessionStorage])).not.toMatch(/private-question|FixtureGroup|remaining/)
  expect(JSON.stringify(effects)).not.toMatch(/acct-|private-question|FixtureGroup/)
  delete errors.codex
  await boot()
  tab('提醒设置')
  expect(balance('codex').textContent).not.toContain('8%')
  await click('启用查询', balance('codex'))
  expect(balance('codex').textContent).toContain('8%')
  expect(urgent()).toHaveLength(1)
  remaining.codex = 85
  await tick(300_000)
  expect(effects.filter(e => e.action === 'restored')).toHaveLength(1)
  tab('对话设置')
  await diagnose('codex')
  tab('我的精灵')
  await click('和小白聊天')
  expect(draft().value).toBe('')
  expect(history()).not.toContain('private-question')
  expect(turns).toHaveLength(1)
})

it('revokes anonymous access even when logout carries the same null account reference', async () => {
  const { account, errors, turns } = replay()
  account.antigravity = null
  await boot()
  tab('提醒设置')
  await click('启用查询', balance('antigravity'))
  tab('对话设置')
  await diagnose('antigravity')
  emit('open-chat', 'antigravity')
  await send('anonymous-turn')
  expect(turns[0]!.request.accountRef).toBeNull()
  write('anonymous-draft')
  errors.antigravity = 'signedOut'
  await click('关闭对话')
  tab('提醒设置')
  await click('刷新', balance('antigravity'))
  expect(ipc.invoke).toHaveBeenCalledWith('cancel_chat', { request: turns[0]!.request })
  emit('open-chat', 'antigravity')
  expect(history()).not.toContain('anonymous-turn')
  expect(draft().value).toBe('')
  await send('blocked')
  expect(turns).toHaveLength(1)
})

it('discards a successful login probe overtaken by a different account before allowing recheck', async () => {
  const { account, snapshot, turns } = replay()
  await boot()
  tab('提醒设置')
  await click('启用查询', balance('codex'))
  tab('对话设置')
  const row = region('Codex 检测')
  await click('检测版本', row)
  const previous = account.codex
  let complete!: (report: Report) => void
  ipc.invoke.mockImplementationOnce(() => new Promise<Report>(resolve => { complete = resolve }))
  await click('检测登录与额度', row)
  await tick(1)
  account.codex = 'acct-aaaaaaaaaaaaaaaa'
  emit('quota-updated', snapshot('codex'))
  await act(async () => {
    complete({ accountRef: previous, cli: 'ready', version: 'fixture', transport: 'ready',
      quota: 'ready', login: 'chatgpt', chat: 'ready' })
  })
  expect(row.textContent).toContain('检测未完成')
  emit('open-chat', 'codex')
  await send('blocked')
  expect(turns).toHaveLength(0)
  await click('重新检测')
  await diagnose('codex')
  emit('open-chat', 'codex')
  await send('fresh')
  expect(turns[0]!.request.accountRef).toBe(account.codex)
})

it.each(['signedOut', 'stale'])('a direct chat %s response revokes the old quota, draft and send permission', async reason => {
  const { turns } = replay()
  await boot()
  await diagnose('codex')
  tab('提醒设置')
  await click('启用查询', balance('codex'))
  expect(balance('codex').textContent).toContain('60%')
  emit('open-chat', 'codex')
  await send('before-logout')
  act(() => turns[0]!.stream.onmessage('old-partial'))
  write('old-draft')
  await act(async () => turns[0]!.fail(reason))
  act(() => turns[0]!.stream.onmessage('after-logout'))
  expect(history()).not.toMatch(/old-partial|before-logout|after-logout/)
  expect(draft().value).toBe('')
  expect(screen.getByRole('button', { name: '重新检测' })).toBeTruthy()
  await send('blocked')
  expect(turns).toHaveLength(1)
  await click('关闭对话')
  expect(balance('codex').textContent).not.toContain('60%')
  expect(balance('codex').textContent).toContain('启用查询')
})

it('denied usage access does not interrupt an authorized ACP stream', async () => {
  const { errors, turns } = replay()
  await boot()
  await diagnose('antigravity')
  emit('open-chat', 'antigravity')
  await send('keep-answering')
  await click('关闭对话')
  errors.antigravity = 'restricted'
  tab('提醒设置')
  await click('启用查询', balance('antigravity'))
  expect(balance('antigravity').textContent).toContain('账号权限不足')
  expect(ipc.invoke).not.toHaveBeenCalledWith('cancel_chat', { request: turns[0]!.request })
  await act(async () => {
    turns[0]!.stream.onmessage('still-working')
    turns[0]!.finish()
  })
  emit('open-chat', 'antigravity')
  expect(history()).toContain('still-working')
})

it('dispatches automatic sources through the desktop bridge without using chat or mixing plan identities', async () => {
  const { errors } = replay()
  errors.antigravity = 'signedOut'
  render(<Workbench host={{ ...desktop!, welcome: false }} />)
  await tick(0)
  const calls = (name: string) => ipc.invoke.mock.calls.filter(([cmd]) => cmd === name).map(([, args]) => args)
  expect(calls('read_quota').map(a => a.runtime).sort()).toEqual(['antigravity', 'claude', 'codex', 'glm', 'qwen', 'zai'])
  expect(calls('send_chat')).toEqual([])
  expect(calls('probe_runtime')).toEqual([])
  tab('提醒设置')
  expect(screen.queryByRole('region', { name: 'Antigravity 额度' })).toBeNull()
  expect(region('Claude Code 额度').textContent).toContain('60%')
  expect(balance('codex').textContent).toContain('60%')
  expect(screen.queryByLabelText('星星的额度来源')).toBeNull()
  tab('我的精灵')
  await click('设置星星')
  fireEvent.change(screen.getByLabelText('星星的额度来源'), { target: { value: 'qwen' } })
  await click('保存')
  expect(screen.getByRole('article', { name: '星星' }).textContent).toContain('千问 · 百炼')
  expect(calls('read_quota')).toHaveLength(6)
  expect(calls('send_chat')).toHaveLength(0)
})
