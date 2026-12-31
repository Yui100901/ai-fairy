// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { defaults } from '../../profiles/model'
import type { ChatApi, ChatRequest } from './api'
import { ChatPanel } from './ChatPanel'

beforeEach(() => {
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) { this.open = true },
    close(this: HTMLDialogElement) { this.open = false },
  })
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

interface Request {
  request: ChatRequest
  delta: (text: string) => void
  finish: () => void
  fail: (code: string) => void
}

const draft = () => screen.getByRole('textbox') as HTMLTextAreaElement
const write = (text: string) => fireEvent.change(draft(), { target: { value: text } })
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }))
const send = (text: string) => { write(text); click('发送') }
const transcript = () => screen.getByRole('log').textContent

function mount(ready = true) {
  const requests: Request[] = []
  const api = {
    send: vi.fn<ChatApi['send']>((request, _text, delta) => new Promise<void>((finish, fail) => {
      requests.push({ request, delta, finish, fail })
    })),
    cancel: vi.fn<ChatApi['cancel']>(async () => {}),
    reset: vi.fn<ChatApi['reset']>(async () => {}),
  }
  const pets = defaults().pets
  const enabled = ready ? { codex: true, antigravity: true } : undefined
  const props = { pets, api, enabled, onClose: vi.fn() }
  const focus = { petId: 'codex' as const, serial: 1 }
  const ui = render(<ChatPanel {...props} focus={focus} />)
  return { ...ui, requests, api, props, focus }
}

it('keeps interleaved deltas and drafts separate through 20 switches, hide and late cancellation', async () => {
  vi.useFakeTimers()
  const { requests, props, rerender, api } = mount()
  send('A 问题')
  write('A 草稿')
  click(/星星/)
  send('B 问题')
  write('B 草稿')
  const [first, second] = requests as [Request, Request]
  expect(first.request.requestId).not.toEqual(second.request.requestId)
  expect(first.request).toMatchObject({ petId: 'codex', runtime: 'codex', generation: 1, accountRef: null })
  expect(second.request.petId).toBe('antigravity')
  const whiteTab = screen.getByRole('button', { name: /小白/ })
  const starTab = screen.getByRole('button', { name: /星星/ })
  for (let i = 0; i < 20; i++) {
    act(() => {
      second.delta('B' + i)
      first.delta('A' + i)
      vi.advanceTimersByTime(16)
    })
    const white = i % 2 === 0
    fireEvent.click(white ? whiteTab : starTab)
    expect(draft().value).toBe(white ? 'A 草稿' : 'B 草稿')
    expect(transcript()).toContain((white ? 'A' : 'B') + i)
    expect(transcript()).not.toContain(white ? 'B' : 'A')
  }
  click('停止回复')
  expect(api.cancel).toHaveBeenCalledWith(second.request)
  expect(screen.getByText('已停止回复')).toBeTruthy()
  rerender(<ChatPanel {...props} />)
  expect(screen.queryByRole('dialog')).toBeNull()
  await act(async () => {
    first.delta('完成')
    second.delta('迟到')
    second.fail('timeout')
    first.finish()
  })
  rerender(<ChatPanel {...props} focus={{ petId: 'codex', serial: 2 }} />)
  expect(transcript()).toContain('完成')
  expect(draft().value).toBe('A 草稿')
  click(/星星/)
  expect(transcript()).not.toMatch(/迟到|完成|超时/)
  expect(draft().value).toBe('B 草稿')
  expect(api.send).toHaveBeenCalledTimes(2)
})

it('honors Chinese IME composition, Shift+Enter, repeat protection and Unicode length', () => {
  const { api } = mount()
  write('精灵')
  const enter = { key: 'Enter' }
  fireEvent.compositionStart(draft())
  fireEvent.keyDown(draft(), enter)
  fireEvent.compositionEnd(draft())
  fireEvent.keyDown(draft(), { ...enter, keyCode: 229 })
  fireEvent.keyDown(draft(), { ...enter, isComposing: true })
  fireEvent.keyDown(draft(), { ...enter, shiftKey: true })
  fireEvent.keyDown(draft(), { ...enter, repeat: true })
  write('精'.repeat(8001))
  fireEvent.keyDown(draft(), enter)
  expect(api.send).not.toHaveBeenCalled()
  write('🌿'.repeat(8000))
  fireEvent.keyDown(draft(), enter)
  write('下一条')
  fireEvent.keyDown(draft(), enter)
  expect(draft().value).toBe('下一条')
  expect(api.send).toHaveBeenCalledOnce()
})

it('renders a long reply as inert text, copies the entire reply, and isolates new sessions', async () => {
  const { requests, api, container } = mount()
  const writeText = vi.fn(async () => {})
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
  send('长回复')
  const full = '<img onerror=alert()>\n'.repeat(50)
  await act(async () => {
    requests[0]!.delta(full)
    requests[0]!.finish()
  })
  expect(container.querySelector('img')).toBeNull()
  click('展开全文')
  click('收起')
  await act(async () => { click('复制') })
  expect(writeText).toHaveBeenCalledWith(full)
  expect(screen.getByText('已复制')).toBeTruthy()
  await act(async () => { click('新建会话') })
  expect(api.reset).toHaveBeenCalledWith(expect.objectContaining({ petId: 'codex' }))
  expect(transcript()).toContain('新会话')
  expect(api.send).toHaveBeenCalledOnce()
  Reflect.deleteProperty(navigator, 'clipboard')
})

it('confirms a local clear, cancels just this request and never appends its late result', async () => {
  const { requests, api } = mount()
  send('旧问题')
  write('先留着')
  click('清空本地历史')
  expect(screen.getByText(/长期记忆和服务端记录不受影响/)).toBeTruthy()
  click('取消')
  expect(api.cancel).not.toHaveBeenCalled()
  click('清空本地历史')
  await act(async () => { click('确认清空') })
  expect(api.cancel).toHaveBeenCalledWith(requests[0]!.request)
  expect(api.reset).toHaveBeenCalledOnce()
  expect(draft().value).toBe('先留着')
  send('新问题')
  act(() => {
    requests[1]!.delta('新答案')
    requests[0]!.delta('旧答案')
  })
  expect(transcript()).not.toContain('旧')
  expect(transcript()).toContain('新答案')
})

it('retires an incompatible binding immediately without discarding the other pet', () => {
  const { requests, api, props, focus, rerender } = mount()
  send('旧账号问题')
  write('旧草稿')
  click(/星星/)
  write('星星草稿')
  const next = props.pets.map((pet, index) => index ? pet : {
    ...pet, generation: 2, runtime: 'antigravity' as const, accountRef: 'opaque-id',
  })
  rerender(<ChatPanel {...props} pets={next} focus={focus} />)
  expect(api.cancel).toHaveBeenCalledWith(requests[0]!.request)
  expect(draft().value).toBe('星星草稿')
  click(/小白/)
  expect(draft().value).toBe('')
  expect(screen.getByText('已绑定账号')).toBeTruthy()
  expect(document.body.textContent).not.toContain('opaque-id')
  send('新账号问题')
  act(() => requests[0]!.delta('旧回复'))
  expect(transcript()).not.toContain('旧')
  expect(requests[1]!.request).toMatchObject({
    petId: 'codex', generation: 2, accountRef: 'opaque-id', runtime: 'antigravity',
  })
})

it('stays gated by runtime and keeps explicit offline rehearsal isolated', async () => {
  vi.useFakeTimers()
  const { api, props, focus, rerender } = mount(false)
  write('真草稿')
  click('发送')
  expect(api.send).not.toHaveBeenCalled()
  click('离线演示')
  expect(draft().value).toBe('')
  write('测试')
  click('模拟发送')
  await act(async () => vi.advanceTimersByTime(450))
  expect(transcript()).toContain('你好')
  click('停止回复')
  await act(async () => vi.advanceTimersByTime(2000))
  expect(transcript()).not.toContain('我会继续')
  click('退出演示')
  expect(draft().value).toBe('真草稿')
  expect(transcript()).not.toContain('测试')
  rerender(<ChatPanel {...props} enabled={{ antigravity: true }} focus={focus} />)
  click('发送')
  expect(api.send).not.toHaveBeenCalled()
})

it.each([
  ['disconnected', '断开'], ['timeout', '超时'], ['restricted', '隔离'], ['quota', '不足'],
])('keeps the edited draft on %s and retries only by request', async (code, message) => {
  const { requests, api } = mount()
  send('请重试我')
  write('另一条草稿')
  click(/星星/)
  await act(async () => requests[0]!.fail(code))
  expect(transcript()).not.toContain(message)
  click(/小白/)
  expect(transcript()).toContain(message)
  expect(api.send).toHaveBeenCalledOnce()
  click('重试')
  expect(api.send).toHaveBeenCalledTimes(2)
  expect(api.send.mock.calls[1]![1]).toBe('请重试我')
  expect(requests[1]!.request.requestId).not.toBe(requests[0]!.request.requestId)
  expect(draft().value).toBe('另一条草稿')
})

it('reports an inactive stream once, restores the original draft, and ignores delayed chunks', async () => {
  vi.useFakeTimers()
  const { requests, api, unmount } = mount()
  send('消息')
  act(() => vi.advanceTimersByTime(89_000))
  act(() => requests[0]!.delta('一段回复'))
  act(() => vi.advanceTimersByTime(89_000))
  expect(api.cancel).not.toHaveBeenCalled()
  act(() => vi.advanceTimersByTime(1000))
  expect(api.cancel).toHaveBeenCalledOnce()
  expect(draft().value).toBe('消息')
  expect(transcript()).toContain('超时')
  act(() => requests[0]!.delta('迟到片段'))
  expect(transcript()).not.toContain('迟到片段')
  click('重试')
  unmount()
  expect(api.cancel).toHaveBeenCalledTimes(2)
  expect(vi.getTimerCount()).toBe(0)
})

it('blocks sending after a failed reset instead of reusing old context silently', async () => {
  const { api, requests } = mount()
  send('清空前')
  await act(async () => requests[0]!.finish())
  api.reset.mockRejectedValueOnce('failed')
  click('清空本地历史')
  await act(async () => { click('确认清空') })
  expect(transcript()).not.toContain('清空前')
  send('清空后')
  expect(api.send).toHaveBeenCalledOnce()
  expect(screen.getByRole('alert').textContent).toContain('未能重置')
  await act(async () => { click('新建会话') })
  click('发送')
  expect(api.send).toHaveBeenCalledTimes(2)
})

it('drops stale binding data and never exposes raw adapter exceptions', async () => {
  const { requests } = mount()
  send('先失败')
  await act(async () => requests[0]!.fail('RAW_ADAPTER_DETAIL'))
  expect(document.body.textContent).not.toContain('RAW_ADAPTER_DETAIL')
  expect(draft().value).toBe('先失败')
  click('重试')
  write('旧草稿')
  await act(async () => requests[1]!.fail('stale'))
  expect(draft().value).toBe('')
  expect(transcript()).not.toContain('先失败')
  expect(screen.getByRole('alert').textContent).toContain('绑定已变化')
})

it('A21 keeps the first two requests live when DSH wallet and then DSH are disabled', async () => {
  const { requests, props, focus, rerender, api } = mount()
  const dsh = { ...props.pets[0]!, id: 'dsh' as const, runtime: 'dsh' as const,
    appearance: 'dsh' as const, name: '小鲸', dshEnabled: true, dshBalance: true }
  const enabled = { ...props.enabled, dsh: true }
  rerender(<ChatPanel {...props} focus={focus} pets={[...props.pets, dsh]} enabled={enabled}/>)
  send('Codex')
  click(/星星/)
  send('Antigravity')
  click(/小鲸/)
  send('/help')
  expect(requests.map(q => q.request.petId)).toEqual(['codex', 'antigravity', 'dsh'])
  expect(api.send.mock.calls[2]![1]).toBe('/help')
  rerender(<ChatPanel {...props} focus={focus} pets={[...props.pets, { ...dsh, dshBalance: false }]} enabled={enabled}/>)
  expect(api.cancel).not.toHaveBeenCalled()
  click(/小白/)
  rerender(<ChatPanel {...props} focus={focus}/>)
  expect(api.cancel).toHaveBeenCalledOnce()
  expect(api.cancel).toHaveBeenCalledWith(requests[2]!.request)
  await act(async () => {
    for (const turn of requests) { turn.delta('from-' + turn.request.runtime); turn.finish() }
  })
  expect(transcript()).toContain('from-codex')
  expect(transcript()).not.toContain('from-dsh')
  click(/星星/)
  expect(transcript()).toContain('from-antigravity')
  expect(transcript()).not.toContain('from-dsh')
})

it('reads only a whole successful reply and stops speech independently from chat generation', async () => {
  const speak = vi.fn()
  const cancel = vi.fn()
  vi.stubGlobal('speechSynthesis', { speak, cancel, getVoices: () => [
    { name: '本机', voiceURI: 'local', lang: 'zh', localService: true },
  ] })
  vi.stubGlobal('SpeechSynthesisUtterance', class { constructor(readonly text: string) {} })
  const { requests, api } = mount()
  for (const i of [0, 1, 2]) {
    send('用户问题' + i)
    const request = requests[i]!
    act(() => request.delta('片段' + i))
    expect(screen.queryByRole('button', { name: '朗读' })).toBeNull()
    if (i === 0) click('停止回复')
    else if (i === 1) await act(async () => request.fail('timeout'))
    else await act(async () => {
      request.delta('完整回复')
      request.finish()
    })
  }
  send('新问题')
  write('新草稿')
  expect(speak).not.toHaveBeenCalled()
  click('朗读')
  expect(speak).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ text: '片段2完整回复' }))
  click('停止朗读')
  expect(cancel).toHaveBeenCalledOnce()
  expect(api.cancel).toHaveBeenCalledOnce()
  expect(screen.getByText('停止回复')).toBeTruthy()
  await act(async () => requests[3]!.finish())
  click('朗读')
  click('清空本地历史')
  await act(async () => { click('确认清空') })
  expect(cancel).toHaveBeenCalledTimes(2)
  expect(draft().value).toBe('新草稿')
})

it('publishes first text immediately and completes the same frame with one silence deadline', async () => {
  vi.useFakeTimers()
  const { requests, props, focus, rerender } = mount()
  const reportPhase = vi.fn()
  rerender(<ChatPanel {...props} focus={focus} reportPhase={reportPhase} />)
  const timers = vi.spyOn(window, 'setTimeout')
  send('问题')
  const { delta, finish, request } = requests[0]!
  act(() => {
    delta('首🌙')
    for (let i = 0; i < 999; i++) delta('字')
  })
  expect(transcript()).toContain('首🌙')
  expect(transcript()).not.toContain('字')
  expect(timers.mock.calls.filter(([, ms]) => ms === 90_000)).toHaveLength(1)
  expect(timers.mock.calls.filter(([, ms]) => ms === 100)).toHaveLength(1)
  await act(async () => finish())
  expect(transcript()).toContain('首🌙' + '字'.repeat(999))
  act(() => vi.advanceTimersByTime(90_000))
  expect(reportPhase.mock.calls.map(([, phase, id]) => [phase, id])).toEqual([
    ['chat.thinking', request.requestId], ['chat.replied', request.requestId],
  ])
  expect(JSON.stringify(reportPhase.mock.calls)).not.toContain('首🌙')
})

it('flushes in the absence of RAF, skips layout when scrolled up and follows only within 36px', async () => {
  vi.useFakeTimers()
  vi.stubGlobal('requestAnimationFrame', undefined)
  const { requests } = mount()
  send('后台')
  const log = screen.getByRole('log')
  const height = vi.fn(() => 100)
  Object.defineProperties(log, { scrollHeight: { get: height }, clientHeight: { value: 20 } })
  log.scrollTop = 44
  fireEvent.scroll(log)
  height.mockClear()
  const { delta, finish } = requests[0]!
  act(() => { delta('先'); delta('后'); vi.advanceTimersByTime(99) })
  expect(transcript()).not.toContain('先后')
  act(() => vi.advanceTimersByTime(1))
  expect(transcript()).toContain('先后')
  expect(height).not.toHaveBeenCalled()
  expect(log.scrollTop).toBe(44)
  log.scrollTop = 45
  fireEvent.scroll(log)
  act(() => { delta('又'); delta('来'); vi.advanceTimersByTime(100) })
  expect(log.scrollTop).toBe(100)
  await act(async () => finish())
  expect(transcript()).toContain('先后又来')
})

it('drains accepted tail on stop or failure and discards callbacks across retry and logout', async () => {
  vi.useFakeTimers()
  const { requests } = mount()
  send('中途')
  act(() => { requests[0]!.delta('中'); requests[0]!.delta('途') })
  click('停止回复')
  expect(screen.getByText('中途', { selector: '.chat-reply p' })).toBeTruthy()
  click('重试')
  expect(requests[1]!.request.requestId).not.toBe(requests[0]!.request.requestId)
  await act(async () => {
    requests[0]!.delta('停止后迟到')
    requests[1]!.delta('未')
    requests[1]!.delta('完')
    requests[1]!.fail('network')
  })
  expect(transcript()).toContain('未完')
  expect(transcript()).not.toContain('停止后迟到')
  click('重试')
  await act(async () => {
    requests[1]!.delta('迟到')
    requests[2]!.delta('当前')
    requests[2]!.delta('尾巴')
    requests[2]!.fail('signedOut')
  })
  act(() => vi.advanceTimersByTime(91_000))
  expect(transcript()).not.toMatch(/迟到|当前|尾巴|未完|中途/)
})
