// @vitest-environment jsdom
import { invoke } from '@tauri-apps/api/core'
import { builtinSnapshot } from '../../appearance/catalog'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { defaults, type Profile } from '../../profiles/model'
import type { ChatApi, ChatRequest } from './api'
import { defaultBinding, type ChatService } from './binding'
import { ChatPanel } from './ChatPanel'

vi.mock('@tauri-apps/api/core', async importOriginal => ({
  ...await importOriginal<typeof import('@tauri-apps/api/core')>(), invoke:vi.fn(),
}))

beforeEach(() => {
  vi.mocked(invoke).mockReset()
  vi.mocked(invoke).mockImplementation(async cmd=>{
    if(cmd==='preview_sentiment') return {token:'one-use',revision:1,version:7,text:'有些紧张',expiresMs:45000}
    if(cmd==='preview_chat') return {previewId:'facts',enabled:true,facts:[]}
    if(cmd!=='discard_sentiment') throw Error(cmd)
  })
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) { this.open = true },
    close(this: HTMLDialogElement) { this.open = false },
  })
})
afterEach(() => { cleanup(); vi.useRealTimers() })

function mount(authorized = true) {
  const snapshot = defaults()
  const services: ChatService[] = ['A', 'B'].map(key => ({
    serviceId: 'service-' + key, revision: 3, targetRevision: 2, name: '本机' + key, enabled: true,
    auth: 'none', protocol: 'openai', defaultModel: 'model-' + key, baseUrl: 'http://localhost/' + key,
  }))
  const pets: Profile[] = snapshot.pets.map((p, i) => ({
    ...p, runtime: 'codex', appearance: 'codex', accountRef: 'official-only',
    chat: { ...defaultBinding(), mode: 'direct', serviceId: services[i]!.serviceId, generation: 5, authorized },
  }))
  snapshot.pets = pets
  snapshot.chat = {
    revision: 7, services, defaultServiceId: null,
    targets: Object.fromEntries(pets.map((pet, i) => [pet.id, {
      kind: 'direct', enabled: true, revision: 2, model: services[i]!.defaultModel, serviceId: pet.chat!.serviceId!,
    }])),
  }
  const requests: Array<{
    request: ChatRequest; text: string; delta: (chunk: string) => void; resolve: () => void; reject: (error: string) => void
  }> = []
  const api = {
    send: vi.fn<ChatApi['send']>((request, text, delta) => new Promise<void>((resolve, reject) => {
      requests.push({ request, text, delta, resolve, reject })
    })),
    reset: vi.fn(async () => {}), cancel: vi.fn(async () => {}),
  }
  const save = vi.fn(async () => snapshot)
  const props = {
    pets, api, modelSettings: { snapshot, preview: false, readOnly: false, save },
    focus: { petId: 'codex' as const, serial: 1 }, onClose: vi.fn(), revoked: vi.fn(),
    enabled: { codex: false, antigravity: false },
  }
  return { ...render(<ChatPanel {...props} />), props, api, requests, save }
}

const input = () => screen.getByRole('textbox') as HTMLTextAreaElement
const write = (text: string) => fireEvent.change(input(), { target: { value: text } })
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }))
const send = (text: string) => { write(text); click('发送') }
const transcript = () => screen.getByRole('log').textContent

it('never sends on denial, consent, or while the saved authorization is still pending', async () => {
  const { api, props, save, rerender } = mount(false)
  send('草稿')
  click('核对并授权')
  expect(screen.getByText(/http:\/\/localhost\/A\/chat\/completions/)).toBeTruthy()
  expect(screen.getByText(/可能产生费用/)).toBeTruthy()
  click('暂不授权')
  expect(save).not.toHaveBeenCalled()
  click('核对并授权')
  await act(async () => click('确认授权'))
  expect(save).toHaveBeenCalledExactlyOnceWith(7, { type: 'authorize', petId: 'codex', generation: 5, allow: true })
  click('发送')
  expect(api.send).not.toHaveBeenCalled()
  const pets = props.pets.map(p => ({ ...p, chat: { ...p.chat!, authorized: true } }))
  rerender(<ChatPanel {...props} pets={pets} />)
  expect(api.send).not.toHaveBeenCalled()
  expect(input().value).toBe('草稿')
  click('发送')
  expect(api.send).toHaveBeenCalledOnce()
})

it('keeps two authorized same-runtime directs isolated despite tab changes and official login refreshes', async () => {
  vi.useFakeTimers()
  const { props, requests, rerender, api } = mount()
  send('白')
  write('白草稿')
  click(/星星/)
  send('星')
  write('星草稿')
  const a = requests[0]!
  const b = requests[1]!
  expect(a.request).toMatchObject({ petId: 'codex', generation: 5, accountRef: null,
    direct: { serviceId: 'service-A', revision: 2, model: 'model-A' } })
  expect(b.request).toMatchObject({ petId: 'antigravity', generation: 5, accountRef: null,
    direct: { serviceId: 'service-B', revision: 2, model: 'model-B' } })
  expect(a.request.sessionId).toBeTruthy()
  expect(a.request.sessionId).not.toBe(b.request.sessionId)
  expect(JSON.stringify(a.request)).not.toMatch(/localhost|official-only/)
  const white = screen.getByRole('button', { name: /小白/ })
  const star = screen.getByRole('button', { name: /星星/ })
  for (let i = 0; i < 20; i++) {
    act(() => {
      a.delta('A' + i)
      b.delta('B' + i)
      vi.advanceTimersByTime(16)
    })
    const first = i % 2 === 0
    fireEvent.click(first ? white : star)
    expect(input().value).toBe(first ? '白草稿' : '星草稿')
    expect(transcript()).toContain((first ? 'A' : 'B') + i)
    expect(transcript()).not.toContain(first ? 'B' : 'A')
  }
  rerender(<ChatPanel {...props} epochs={{ codex: 9 }} pets={props.pets.map(p => ({ ...p, accountRef: null }))} />)
  expect(input().value).toBe('星草稿')
  expect(api.cancel).not.toHaveBeenCalled()
  click('停止回复')
  expect(api.cancel).toHaveBeenCalledExactlyOnceWith(b.request)
  await act(async () => { a.resolve(); b.delta('迟到'); b.resolve() })
  expect(transcript()).not.toContain('迟到')
  click(/小白/)
  send('追问')
  expect(requests[2]!.request.sessionId).toBe(a.request.sessionId)
  await act(async () => requests[2]!.resolve())
  await act(async () => click('新建会话'))
  expect(api.reset).toHaveBeenCalledWith(expect.objectContaining({ sessionId: a.request.sessionId }))
  send('新问题')
  expect(requests[3]!.request.sessionId).not.toBe(a.request.sessionId)
})

it('supports one manual retry, drops late output and clears the draft when a direct is rebound', async () => {
  const { requests, api, props, rerender } = mount()
  send('原文')
  await act(async () => requests[0]!.reject('rateLimited'))
  expect(transcript()).toContain('限流')
  expect(api.send).toHaveBeenCalledOnce()
  click('重试')
  expect(api.send).toHaveBeenCalledTimes(2)
  expect(requests[1]!.text).toBe('原文')
  write('不能转发')
  const pets = props.pets.map(p => ({ ...p, chat: { ...p.chat!, generation: 6, authorized: false } }))
  rerender(<ChatPanel {...props} pets={pets} />)
  await waitFor(() => expect(api.cancel).toHaveBeenCalledWith(requests[1]!.request))
  act(() => requests[1]!.delta('过期'))
  expect(input().value).toBe('')
  expect(transcript()).not.toMatch(/原文|过期/)
  expect(screen.queryByText('重试')).toBeNull()
  expect(props.revoked).not.toHaveBeenCalled()
})

it('never falls back to an available official login for a disabled, missing or mismatched target', () => {
  const { props, api, rerender } = mount()
  const settings = props.modelSettings
  const snapshot = settings.snapshot
  const chat = snapshot.chat!
  for (const active of [
    { kind: 'off' as const },
    { kind: 'missing' as const, serviceId: 'service-A' },
    { kind: 'direct' as const, serviceId: 'service-B', revision: 2, model: 'model-B', enabled: true },
  ]) {
    const modelSettings = { ...settings, snapshot: { ...snapshot, chat: { ...chat, targets: { codex: active } } } }
    rerender(<ChatPanel {...props} modelSettings={modelSettings} enabled={{ codex: true }} />)
    send('请勿转交')
    expect(api.send).not.toHaveBeenCalled()
  }
  const pets = props.pets.map(p => ({ ...p, chat: { ...defaultBinding(), mode: 'off' as const } }))
  rerender(<ChatPanel {...props} pets={pets} enabled={{ codex: true }} />)
  send('请勿发送')
  expect(api.send).not.toHaveBeenCalled()
})

it('keeps same-name owners on one direct service unbound to official tools through reorder and deletion', async () => {
  const { api, requests, props, rerender } = mount()
  const pets = ['a', 'b'].map(hex => ({
    ...props.pets[0]!, id: 'pet-' + hex.repeat(32), name: '月亮', runtime: 'unbound' as const,
  }))
  const [a, b] = pets
  const settings = props.modelSettings
  const chat = settings.snapshot.chat!
  const targets = Object.fromEntries(pets.map(p => [p.id, chat.targets!.codex]))
  const shared = { ...props, pets, focus: { petId: a!.id, serial: 2 },
    modelSettings: { ...settings, snapshot: { ...settings.snapshot, pets, chat: { ...chat, targets } } } }
  rerender(<ChatPanel {...shared} />)
  expect(requests).toHaveLength(0)
  send('甲')
  write('甲草稿')
  click(/bbbbbbbb/)
  send('乙')
  write('乙草稿')
  const [first, second] = requests
  expect(first!.request).toMatchObject({ petId: a!.id, runtime: 'unbound', accountRef: null })
  expect(second!.request).toMatchObject({ petId: b!.id, runtime: 'unbound', accountRef: null })
  expect(first!.request.direct).toEqual(second!.request.direct)
  expect(first!.request.sessionId).not.toBe(second!.request.sessionId)
  rerender(<ChatPanel {...shared} pets={[b!, a!]} />)
  expect(input().value).toBe('乙草稿')
  rerender(<ChatPanel {...shared} pets={[b!]} />)
  expect(api.cancel).toHaveBeenCalledExactlyOnceWith(first!.request)
  await act(async () => {
    first!.delta('甲迟到')
    second!.delta('乙自己的答复')
    first!.resolve()
    second!.resolve()
  })
  expect(transcript()).toContain('乙自己的答复')
  expect(transcript()).not.toContain('甲迟到')
  expect(input().value).toBe('乙草稿')
  send('再来一次')
  expect(requests[2]!.request.sessionId).toBe(second!.request.sessionId)
  await act(async () => requests[2]!.resolve())
})

it('sends only opted-in descriptions, renders held props and drops stopped or old frames', async () => {
  const { requests, props, rerender } = mount()
  const pets = props.pets.map(p => ({ ...p, name: '月亮' }))
  rerender(<ChatPanel {...props} pets={pets} />)
  send('普通模式')
  expect(requests[0]!.request.replyActions).toBeUndefined()
  await act(async () => { requests[0]!.delta('⟦1⟧原样'); requests[0]!.resolve() })
  expect(transcript()).toContain('⟦1⟧原样')
  fireEvent.click(screen.getByText(/回复动作 · 关闭/))
  fireEvent.click(screen.getByLabelText(/允许这只精灵/))
  const star = await screen.findByLabelText('送一颗星星')
  await act(async () => { fireEvent.click(star) })
  click('试演')
  expect(screen.getByLabelText('回复动作').textContent).toContain('⭐')
  send('测试')
  expect(screen.queryByLabelText('回复动作')).toBeNull()
  const reply = requests[1]!
  expect(reply.request.replyActions).toEqual(['送一颗星星'])
  const frame = JSON.stringify({ seq: 1, text: '送你🌙', anchors: [[0, 0]] })
  act(() => { reply.delta(frame); reply.delta(frame) })
  expect(transcript()?.split('送你🌙')).toHaveLength(2)
  expect(transcript()).not.toContain('anchors')
  expect(screen.getByLabelText('回复动作').textContent).toContain('⭐')
  click('停止回复')
  expect(screen.queryByLabelText('回复动作')).toBeNull()
  rerender(<ChatPanel {...props} pets={pets} focus={{ petId: pets[1]!.id, serial: 2 }} />)
  send('另一只')
  expect(requests[2]!.request.replyActions).toBeUndefined()
  act(() => reply.delta(JSON.stringify({ seq: 2, text: '过期', anchors: [[4, 0]] })))
  expect(transcript()).not.toContain('过期')
  expect(screen.queryByLabelText('回复动作')).toBeNull()
})

it('limits a solo recipient to the exported catalog and revokes in-flight actions on revision changes', async () => {
  const { requests, props, rerender } = mount()
  const settings = { ...props.modelSettings, solo: true }
  const solo = { ...props, modelSettings: settings }
  rerender(<ChatPanel {...solo} replyCatalog={null} />)
  fireEvent.click(screen.getByText(/回复动作 · 关闭/))
  fireEvent.click(screen.getByLabelText(/允许这只精灵/))
  expect(screen.getByText(/当前没有可用的单宠动作/)).toBeTruthy()
  const only = builtinSnapshot({ actionId: 'core:happy' })
  rerender(<ChatPanel {...solo} replyCatalog={only} />)
  expect(screen.queryByLabelText('送一颗星星')).toBeNull()
  await act(async () => { fireEvent.click(screen.getByLabelText('开心')) })
  send('测试')
  expect(requests[0]!.request.replyActions).toEqual(['开心'])
  rerender(<ChatPanel {...solo} replyCatalog={{ ...only, revision: only.revision + 1 }} />)
  await act(async () => {
    requests[0]!.delta(JSON.stringify({ seq: 1, text: '文字', anchors: [[0, 0]] }))
    requests[0]!.resolve()
  })
  expect(transcript()).toContain('文字')
  expect(screen.queryByLabelText('回复动作')).toBeNull()
  send('再次')
  expect(requests[1]!.request.replyActions).toBeUndefined()
})

const authorizeReview=()=>fireEvent.click(screen.getByLabelText('发送前核对本轮情绪摘要'))

it('reviews locally and includes a one-time confirmation only on the original direct send',async()=>{
  const {api,requests}=mount()
  send('普通问题')
  expect(requests[0]!.request.sentiment).toBeUndefined()
  expect(invoke).not.toHaveBeenCalledWith('preview_sentiment',expect.anything())
  await act(async()=>requests[0]!.resolve())
  authorizeReview()
  send('怎么啦')
  expect(await screen.findByText(/将附加「有些紧张」/)).toBeTruthy()
  expect(api.send).toHaveBeenCalledTimes(1)
  expect(invoke).toHaveBeenCalledWith('preview_sentiment',expect.objectContaining({
    target:expect.objectContaining({petId:'codex'}),text:'怎么啦',serviceRevision:3,
    options:expect.objectContaining({feelings:2,publicTrait:false,visibleEvent:false}),
  }))
  click('仅本轮授权并发送')
  expect(requests[1]!.request.sentiment).toEqual({token:'one-use',confirmed:true})
  expect(requests[1]!.text).toBe('怎么啦')
  expect(JSON.stringify(requests[1]!.request)).not.toContain('有些紧张')
  await act(async()=>requests[1]!.reject('network'))
  click('重试')
  expect(requests[2]!.request.sentiment).toBeUndefined()
  await act(async()=>requests[2]!.resolve())
  expect(transcript()).not.toContain('有些紧张')
})

it('invalidates on editing, switching, consent loss and skip, with no submission on cancel',async()=>{
  const {api,props,requests,rerender}=mount()
  authorizeReview()
  send('测试')
  await screen.findByText(/将附加/)
  write('编辑后')
  expect(screen.queryByText(/将附加/)).toBeNull()
  expect(invoke).toHaveBeenCalledWith('discard_sentiment',{petId:'codex',token:'one-use'})
  click('发送')
  await screen.findByText(/将附加/)
  click('取消')
  expect(api.send).not.toHaveBeenCalled()
  authorizeReview()
  click('发送')
  await screen.findByText(/将附加/)
  click(/星星/)
  send('另一只')
  expect(requests[0]!.request.sentiment).toBeUndefined()
  click(/小白/)
  authorizeReview()
  click('发送')
  await screen.findByText(/将附加/)
  click('跳过摘要并发送')
  expect(requests[1]!.request.sentiment).toBeUndefined()
  await act(async()=>requests[1]!.resolve())
  authorizeReview()
  send('撤权')
  await screen.findByText(/将附加/)
  const pets=props.pets.map(p=>({...p,chat:{...p.chat!,authorized:false}}))
  rerender(<ChatPanel {...props} pets={pets}/>)
  expect(screen.queryByText(/将附加/)).toBeNull()
  expect(screen.queryByLabelText('发送前核对本轮情绪摘要')).toBeNull()
  expect(api.send).toHaveBeenCalledTimes(2)
})

it('keeps omitted history and summary consent independent',async()=>{
  const {props,requests,rerender}=mount()
  const pets=props.pets.map(p=>({...p,chat:{...p.chat!,memoryRevision:9}}))
  rerender(<ChatPanel {...props} pets={pets}/>)
  authorizeReview()
  send('一轮')
  await screen.findByText(/本轮没有匹配的事实/)
  click('不用记忆，核对摘要')
  await screen.findByText(/将附加/)
  click('跳过摘要并发送')
  expect(requests[0]!.request.omitMemory).toBe(true)
  expect(requests[0]!.request.sentiment).toBeUndefined()
  await act(async()=>requests[0]!.resolve())
  authorizeReview()
  send('二轮')
  await screen.findByText(/本轮没有匹配的事实/)
  click('不用记忆，核对摘要')
  await screen.findByText(/将附加/)
  click('仅本轮授权并发送')
  expect(requests[1]!.request).toMatchObject({omitMemory:true,sentiment:{confirmed:true}})
  expect(requests[1]!.request.previewId).toBeUndefined()
})

it('keeps staged envelopes separate and fails a sequence gap before any further frame can play', async () => {
  const { requests, props, rerender, api } = mount()
  const settings = { ...props.modelSettings, solo: true }
  rerender(<ChatPanel {...props} modelSettings={settings} replyCatalog={builtinSnapshot({ actionId: 'core:happy' })} />)
  fireEvent.click(screen.getByText(/回复动作 · 关闭/))
  fireEvent.click(screen.getByLabelText(/允许这只精灵/))
  await act(async () => fireEvent.click(screen.getByLabelText('开心')))
  send('开始')
  const { delta, resolve, request } = requests[0]!
  const frame = (seq: number, text: string, anchors: number[][] = []) => JSON.stringify({ seq, text, anchors })
  act(() => {
    for (const f of [frame(1, '🌙'), frame(2, '', [[2, 0]]), frame(2, '', [[2, 0]]), frame(3, '明')]) delta(f)
  })
  expect(transcript()).toContain('🌙')
  expect(screen.getByLabelText('回复动作')).toBeTruthy()
  await act(async () => {
    delta(frame(5, '断序'))
    delta(frame(4, '迟到'))
    resolve()
  })
  expect(api.cancel).toHaveBeenCalledExactlyOnceWith(request)
  expect(transcript()).toContain('🌙明')
  expect(transcript()).not.toMatch(/断序|迟到|anchors/)
  expect(screen.queryByLabelText('回复动作')).toBeNull()
  expect(transcript()).toContain('服务返回格式错误')
})
