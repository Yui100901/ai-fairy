// @vitest-environment jsdom
import { StrictMode } from 'react'
import { setFrame } from '../appearance/frame'
import { hotspotAt, type Hotspot } from '../appearance/hotspots'
import { localDeadlineCases } from '../../tests/support/localDeadline'
import { act, cleanup, fireEvent, render, renderHook, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { demoAction, openDemo } from '../../tests/demoHelpers'
import { fresh, type Diary } from '../calendar/clock'
import * as calendarClient from '../calendar/client'
import { reminderTargets, useDiary, useReminders } from '../calendar/runtime'
import { standard, type Settings } from '../social/model'
import { FloatingPet } from '../pet/FloatingPet'
import { useWindowLines } from '../pet/lines'
import { useWindowReaction } from '../pet/reactions'
import { Workbench } from '../App'
import { pets } from '../preview/model'
import { defaults, type Group } from '../profiles/model'
import { useSpeech } from '../voice/speech'
import { defaultTts } from '../voice/tts'
import { studioApi } from './api'
import { defaultStudio, type Library, type Line, type Scene, type StudioApi } from './model'
import { useLines } from './runtime'
import { pageEnvironment, RuntimeEnvironment } from '../runtime/environment'
import { useSingleScene } from '../runtime/presenter'
import type { SingleSequence } from '../runtime/single'

vi.mock('../pet/groupFrames', () => ({
  useGroupFrames: (_: unknown, frames: { action: string }[]) =>
    frames.map(({ action }) => <canvas data-action={action} />),
}))

class Channel {
  static all = new Set<Channel>()
  static sent: unknown[] = []
  static paint = true
  onmessage?: (event: MessageEvent) => void
  constructor(readonly name: string) { Channel.all.add(this) }
  postMessage(data: unknown) {
    if (this.name.startsWith('ai-fairy:lines:')) Channel.sent.push(data)
    const cue=data as {type?:string;confirm?:boolean;round?:number;action?:string}
    if (cue?.type==='show' && cue.confirm && Channel.paint) {
      queueMicrotask(()=>this.onmessage?.(new MessageEvent('message',{data:{
        type:'painted',round:cue.round,action:cue.action,
      }})))
    }
    for (const other of Channel.all) {
      if (other !== this && other.name === this.name) other.onmessage?.(new MessageEvent('message', { data }))
    }
  }
  close() { Channel.all.delete(this) }
}

beforeEach(() => {
  vi.stubGlobal('BroadcastChannel', Channel)
  vi.useFakeTimers()
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
  Channel.sent = []
  Channel.paint=true
  subscriptions.clear()
  expect(Channel.all.size).toEqual(0)
})

function phrase(scene: Scene, extra: Partial<Line> = {}): Line {
  return { scene, id: scene, text: scene + ' 台词', priority: 10, weight: 1, cooldown: 0,
    voice: 'silent', audio: 'private-token', ...extra }
}
const library: Library = {
  id: 'lib-sample', name: '星光',
  lines: [phrase('summon'), phrase('head', { action: 'talking' }), phrase('play'), phrase('land'), phrase('idle')],
}

function fixture() {
  const [first, second] = defaults().pets
  const pet = { ...first!, revision: 8, accountRef: 'secret-account',
    dialogue: { voice: 'line' as const, idleSeconds: 10, libraryId: library.id } }
  const loadBook = vi.fn<StudioApi['loadBook']>(async () => library)
  const line = vi.fn()
  const options: Omit<Parameters<typeof useLines>[0], 'speech'> = {
    api: { ...studioApi, loadBook }, tts: defaultTts(), pets: [pet, second!],
    studio: defaultStudio(), open: [pet.id], busy: false, muted: false,
  }
  const setup = (initialProps = options) => renderHook(props => {
    const speech = useSpeech(true, props.tts, props.pets)
    return useLines({ ...props, speech: { ...speech, line } })
  }, { initialProps, wrapper: StrictMode })
  return { options, setup, line, loadBook, pet }
}

const advance = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })

function calendar(open = true) {
  const { options, pet, line, loadBook } = fixture()
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
  const reminder = { ...fresh(pet.id, Date.now() - 55_000), id: 'now', kind: 'delay' as const, minutes: 1,
    action: 'builtin/core:happy', message: '喝水啦' }
  const later = { ...reminder, id: 'later', minutes: 20 }
  let book: Diary = { plans: [reminder, later], revision: 1 }
  let changed: (revision: number) => void = () => {}
  vi.spyOn(calendarClient, 'nativeCalendar').mockReturnValue(true)
  vi.spyOn(calendarClient, 'openDiary').mockImplementation(async () => book)
  vi.spyOn(calendarClient, 'onChange').mockImplementation(async callback => {
    changed = callback
    return () => {}
  })
  vi.spyOn(calendarClient, 'editDiary').mockImplementation(async () =>
    book = { plans: [later], revision: book.revision + 1 })
  let offer: (event: calendarClient.Offer) => void = () => {}
  vi.spyOn(calendarClient, 'watch').mockImplementation(present => {
    offer = present
    return () => { offer = () => {} }
  })
  async function deliver() {
    await advance()
    await act(async () => offer({ id: 'now', ticket: 7, actors: [pet.revision], revision: book.revision }))
    await advance()
  }
  vi.spyOn(calendarClient, 'claim').mockImplementation(async (_, accepted) => {
    if (!accepted || book.revision !== 1) return false
    book = { revision: 2, plans: [{ ...reminder, through: 'fixture', delivered: true }, later] }
    changed(book.revision)
    return true
  })
  const view = renderHook(state => {
    const diary = useDiary('background')
    const speech = useSpeech(true, options.tts, options.pets)
    const settings = { config: { pets: { [pet.id]: { ...standard, paused: state === 'paused' } } } } as Settings
    const open = state === 'recalled' ? [] : options.pets.map(p => p.id)
    const lines = useLines({ ...options, open, muted: state === 'quiet', busy: state === 'busy',
      speech: { ...speech, line }, reminders: reminderTargets(diary, settings) })
    useReminders({ diary, settings, pets: options.pets, eligible: id => open.includes(id),
      busy: state === 'busy' || state === 'quiet', celebrate: lines.celebrate })
    return { diary, ...lines }
  }, { initialProps: open ? 'open' : 'recalled' })
  const hide = (value: boolean) => {
    hidden.mockReturnValue(value)
    fireEvent(document, new Event('visibilitychange'))
  }
  const actions = () => Channel.sent.flatMap(data => {
    const message = data as { type: string; action: string }
    return message.type === 'show' ? [message.action] : []
  })
  return { view, pet, hide, line, loadBook, actions, deliver }
}

it('delivers one due sequence to the desktop while hidden without random lines, voice or replay', async () => {
  const { view, pet, hide, line, loadBook, actions, deliver } = calendar()
  await deliver()
  expect([...Channel.all].map(c => c.name)).toEqual(['ai-fairy:lines:v1:' + pet.id + '/' + pet.revision])
  expect(actions()).toEqual(['core:happy'])
  const claimed = view.result.current.diary.book!.plans[0]!.through
  expect(claimed).toBeTruthy()
  for (let i = 0; i < 3; i++) { hide(false); hide(true) }
  await advance(1200)
  expect(actions()).toEqual(['core:happy', 'core:idle'])
  view.result.current.trigger(pet.id, 'head')
  await advance(30_000)
  hide(false)
  await advance()
  expect(view.result.current.diary.book!.plans[0]!.through).toEqual(claimed)
  expect(actions()).toEqual(['core:happy', 'core:idle'])
  expect(loadBook).not.toHaveBeenCalled()
  expect(line).not.toHaveBeenCalled()
})

it('finishes a foreground reminder on the desktop when the house is hidden between beats', async () => {
  const { hide, actions, deliver } = calendar()
  hide(false)
  await deliver()
  expect(actions()).toEqual(['core:happy'])
  hide(true)
  await advance(1250)
  expect(actions()).toEqual(['core:happy', 'core:idle'])
})

it('keeps closed actors off the bus and unclaimed until they appear', async () => {
  const { view, actions, deliver } = calendar(false)
  await advance(10_000)
  expect(Channel.all.size).toBe(0)
  expect(view.result.current.diary.book!.plans[0]!.through).toBeUndefined()
  view.rerender('open')
  await deliver()
  expect(actions()).toEqual(['core:happy'])
})

it.each(['recalled', 'quiet', 'busy', 'paused', 'revoked'])('interrupts a hidden reminder when %s', async reason => {
  const { view, actions, deliver } = calendar()
  await deliver()
  expect(actions()).toEqual(['core:happy'])
  if (reason === 'revoked') {
    const diary = view.result.current.diary
    await act(async () => { await diary.save('now') })
  } else view.rerender(reason)
  expect(Channel.sent).toContainEqual({ type: 'clear' })
  view.rerender('open')
  await advance(10_000)
  expect(actions()).toEqual(['core:happy'])
})

const tea: SingleSequence = {
  sourceId: 'tea', actionId: 'tea:pause', substitute: false, duration: 2200,
  beats: [{ at: 0, action: 'tea:pick' }, { at: 1000, action: 'tea:sip' }],
}
import type { IdleRecipe } from '../runtime/scenePlan'
import type { Plan, stimulate } from '../psychology/bridge'

const subscriptions = vi.hoisted(()=>new Map<string,IdleRecipe>())
vi.mock('../psychology/useMind',()=>({
  useHouseMinds:()=>({loading:false,recipes:subscriptions}),
  useWindowMind:()=>({status:'detached'}),useActivity:()=>{},
}))

// These fixtures are fixed host responses. Native scene tests exercise the
// clock, weighted tiers, cooldowns, substitution and actor allocation.
function nativeScene(idleMs=10_000){
  const receipt=vi.fn<NonNullable<IdleRecipe['receipt']>>(async()=>true)
  const report=vi.fn<typeof stimulate>(async(_pet,kind,id,detail)=>{
    if (!detail?.scene || kind==='pet.interaction') return
    const scene=detail.scene as Scene
    const action={summon:'happy',head:'talking',play:'playing',land:'happy',idle:'idle'}[scene]
    return proposal(id,scene,{member:detail.member,action})
  })
  const mind:IdleRecipe={revision:1,catalogRevision:1,idleMs,report,receipt}
  subscriptions.set('codex',mind)
  return {mind,report,receipt}
}
function proposal(id:string,scene:Scene,single:Plan['single']={}):Plan{
  return {kind:`pet.${scene}`,decisionId:id,revision:1,catalogRevision:1,version:1,reason:'selected',
    single:{action:'happy',line:phrase(scene,{voice:'tts'}),libraryId:library.id,...single}}
}

it('does not start a fallback scene while the original is loading or unavailable',async()=>{
  const {setup,loadBook,line}=fixture()
  const view=setup()
  await advance(240_000)
  expect(view.result.current.cues).toEqual({})
  expect(loadBook).not.toHaveBeenCalled()
  expect(line).not.toHaveBeenCalled()
  expect(Channel.sent).toEqual([])
})

it('cancels an unresolved sentence atom on takeover and displays only the next native plan', async () => {
  const { pet, line, options } = fixture()
  const {mind,report,receipt}=nativeScene()
  let complete!: (value: SingleSequence) => void
  const resolve = vi.fn<() => Promise<SingleSequence>>()
  resolve.mockImplementationOnce(() => new Promise(done => { complete = done }))
  report.mockImplementation(async(_pet,kind,id)=>kind==='pet.head' ? proposal(id,'head',{action:'tea/tea:pick'}):undefined)
  const setup = renderHook((blocked:boolean) => useSingleScene({
    api: options.api, speech: { phase: 'idle', line, stopLine: vi.fn() }, voiceRevision: 1, muted: false, busy: false,
    lineAction: resolve,
  }, { pet, mind, open: true, blocked, libraryId: library.id }), {initialProps:false})
  await advance()
  const head=()=>act(async()=>{setup.result.current.trigger('head')})
  await head()
  expect(resolve).toHaveBeenCalledOnce()
  setup.rerender(true)
  await act(async()=>complete(tea))
  expect(receipt).toHaveBeenCalledWith(pet,expect.anything(),'cancelled')
  expect(line).not.toHaveBeenCalled()
  report.mockImplementation(async(_pet,kind,id)=>kind==='pet.head'?proposal(id,'head',{action:'done'}):undefined)
  setup.rerender(false)
  await head()
  expect(setup.result.current.cue).toMatchObject({action:'done',message:'head 台词'})
  expect(resolve).toHaveBeenCalledOnce()
  expect(line).toHaveBeenCalledOnce()
})

it('accepts the same immutable sequence, line and voice once across its beats',async()=>{
  const {mind,receipt,report}=nativeScene(90_000)
  report.mockImplementation(async(_pet,kind,id)=>kind==='pet.idle' ? proposal(id,'idle',{action:'tea/tea:pick'}):undefined)
  const {pet,line,options}=fixture()
  const resolve=vi.fn(async()=>tea)
  const view=renderHook(()=>useSingleScene({api:options.api,lineAction:resolve,
    speech:{phase:'idle',line,stopLine:vi.fn()},voiceRevision:1,muted:false,busy:false},
  {pet,mind,open:true,blocked:false,libraryId:library.id}))
  await advance(89_999)
  expect(resolve).not.toHaveBeenCalled()
  await advance(1)
  expect(view.result.current.cue).toMatchObject({sourceId:'tea',action:'tea:pick',message:'idle 台词'})
  await advance(1000)
  expect(view.result.current.cue?.action).toBe('tea:sip')
  await advance(2500)
  expect(view.result.current.cue).toBeUndefined()
  expect(resolve).toHaveBeenCalledOnce()
  expect(line).toHaveBeenCalledOnce()
  expect(receipt.mock.calls.map(row=>row[2])).toEqual(['playing','completed'])
})

it('does not consume or voice a plan without an actual paint',async()=>{
  const {report,receipt}=nativeScene()
  Channel.paint=false
  const {setup,line,loadBook}=fixture()
  setup()
  await advance(3600)
  expect(report).toHaveBeenCalledOnce()
  expect(receipt.mock.calls.map(row=>row[2])).toEqual(['cancelled'])
  expect(line).not.toHaveBeenCalled()
  expect(loadBook).not.toHaveBeenCalled()
})

it('fires once on a real opening, never on strict remounts, renames, unmuting or a profile refresh', async () => {
  nativeScene()
  const { setup, options, loadBook, line, pet } = fixture()
  const { rerender, result, unmount } = setup({ ...options, busy: true })
  await advance()
  expect(line).not.toHaveBeenCalled()
  rerender(options)
  await advance()
  expect(line).toHaveBeenCalledOnce()
  expect(loadBook).not.toHaveBeenCalled()
  expect(result.current.cues.codex).toEqual({ action: 'happy', message: 'summon 台词' })
  rerender({ ...options, pets: [{ ...pet, name: '新名字', revision: 9 }] })
  rerender({ ...options, muted: true })
  rerender(options)
  await advance()
  expect(line).toHaveBeenCalledOnce()
  expect(result.current.cues.codex).toBeUndefined()
  rerender({ ...options, open: [] })
  rerender(options)
  await advance()
  expect(line).toHaveBeenCalledTimes(2)
  unmount()
  expect(vi.getTimerCount()).toBe(0)
})

it.each(['close', 'outfit', 'book', 'mute', 'busy pet', 'hidden', 'timeout'] as const)(
  'drops late results on %s and does not leak an idle task', async reason => {
    const { setup, options, pet, line } = fixture()
    const {report,receipt}=nativeScene()
    let complete!: (data: Plan) => void
    report.mockImplementationOnce(() => new Promise(resolve => { complete = resolve }))
    const { result, rerender, unmount } = setup()
    await advance()
    if (reason === 'close') rerender({ ...options, open: [] })
    if (reason === 'outfit') rerender({ ...options, pets: [{ ...pet, appearance: 'antigravity' }] })
    if (reason === 'book') rerender({ ...options, pets: [{ ...pet, dialogue: { ...pet.dialogue, libraryId: 'lib-other' } }] })
    if (reason === 'mute') rerender({ ...options, muted: true })
    if (reason === 'busy pet') rerender({ ...options, blocked: [pet.id] })
    if (reason === 'hidden') {
      vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
      fireEvent(document, new Event('visibilitychange'))
    }
    if (reason === 'timeout') await advance(3001)
    await act(async () => complete(proposal('stale','summon')))
    expect(receipt.mock.calls.map(row=>row[2])).toEqual(['cancelled'])
    expect(result.current.cues.codex).toBeUndefined()
    expect(line).not.toHaveBeenCalled()
    unmount()
    expect(vi.getTimerCount()).toBe(0)
  },
)

it('uses the saved slot and a single system voice for both a cabin card and its live desktop copy', async () => {
  nativeScene()
  const { options, pet, loadBook } = fixture()
  const speak = vi.fn()
  const cancel = vi.fn()
  vi.stubGlobal('SpeechSynthesisUtterance', class { constructor(readonly text: string) {} })
  vi.stubGlobal('speechSynthesis', { speak, cancel, getVoices: () => [
    { name: '本机', voiceURI: 'local', lang: 'zh', localService: true },
  ] })
  loadBook.mockResolvedValue({ ...library, lines: library.lines.map(line => ({ ...line, voice: 'tts' })) })
  let shown = false
  const watch = async () => () => {}
  const host = {
    list: async () => shown ? [pet.id] : [], watch, drag: vi.fn(),
    show: async () => { shown = !shown }, studio: options.api,
    profiles: { watch, list: async () => ({ ...defaults(), pets: options.pets }),
      update: vi.fn(), recover: vi.fn(), visual: async () => pet },
  }
  const main = render(<Workbench host={host} />)
  await advance()
  const card = within(screen.getByRole('article', { name: '小白' }))
  fireEvent.click(card.getByText('召唤到桌面'))
  await advance()
  expect(card.getByText('summon 台词')).toBeTruthy()
  const desktop = render(<FloatingPet pet={pets[0]} host={host} />)
  await advance()
  expect(within(desktop.container).getByText('summon 台词')).toBeTruthy()
  expect(speak).toHaveBeenCalledOnce()
  openDemo()
  demoAction('摸摸头')
  await advance()
  expect(speak).toHaveBeenCalledOnce()
  expect(within(desktop.container).queryByText('head 台词')).toBeNull()
  fireEvent.click(screen.getByRole('checkbox', { name: '联动桌面' }))
  demoAction('摸摸头')
  await advance()
  expect(within(screen.getByRole('article', { name: '小白' })).getByText('head 台词')).toBeTruthy()
  expect(within(desktop.container).getByText('head 台词')).toBeTruthy()
  expect(speak.mock.calls.map(([utterance]) => utterance.text)).toEqual(['summon 台词', 'head 台词'])
  main.rerender(<Workbench host={host} recording />)
  expect(cancel).toHaveBeenCalledTimes(2)
  expect(screen.queryAllByText('head 台词')).toHaveLength(0)
})

it('retains a single window listener while inspecting, but no idle, house triggers, reminders or stale replies', async () => {
  const { setup, options, pet, line } = fixture()
  const { report, receipt } = nativeScene()
  const view = setup()
  await advance(3500)
  const name = 'ai-fairy:lines:v1:' + pet.id + '/' + pet.revision
  const owner = [...Channel.all].find(bus => bus.name === name)!
  const sender = new Channel(name)
  const page = { id: pet.id, visualRevision: pet.revision, revision: 1 }
  const edit = { ...options, muted: true, reminders: true, inspection: null }
  const live = { ...edit, inspection: page }
  const tap = (eventId: string) => act(async () => sender.postMessage({
    type: 'gesture', scene: 'head', stage: 'head', member: 0, eventId, at: Date.now(), expires: Date.now() + 3000,
  }))
  report.mockClear()
  receipt.mockClear()
  line.mockClear()
  for (let i = 0; i < 3; i++) {
    view.rerender(edit)
    await tap('editing-' + i)
    view.rerender(live)
    view.result.current.trigger(pet.id, 'head')
    const claim = vi.fn(() => true)
    expect(view.result.current.celebrate({ cast: [{ id: pet.id }], action: 'happy', message: '', ornament: undefined }, claim)).toBe(false)
    expect(claim).not.toHaveBeenCalled()
    await advance(25_000)
    expect([...Channel.all].filter(bus => bus.name === name)).toEqual([owner, sender])
    view.rerender(options)
  }
  for (const inspection of [{ ...page, revision: 2 }, { ...page, visualRevision: 9 }, { ...page, id: 'antigravity' }]) {
    view.rerender({ ...live, inspection })
    await tap('other-' + inspection.id)
  }
  expect(report).not.toHaveBeenCalled()
  view.rerender(live)
  await tap('once')
  await tap('once')
  expect(report).toHaveBeenCalledTimes(1)
  expect(line).toHaveBeenCalledTimes(1)
  await advance(3500)
  expect(receipt.mock.calls.map(row => row[2])).toEqual(['playing', 'completed'])
  let finish!: (plan: Plan) => void
  report.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  await tap('delayed')
  view.rerender(edit)
  view.rerender(live)
  await act(async () => finish(proposal('delayed', 'head')))
  expect(receipt.mock.calls.map(row => row[2])).toEqual(['playing', 'completed', 'cancelled'])
  expect(line).toHaveBeenCalledTimes(1)
  view.rerender({ ...live, blocked: [pet.id] })
  await tap('work')
  expect(Channel.all.has(owner)).toBe(false)
  view.rerender({ ...live, pets: [{ ...pet, enabled: false }] })
  await tap('revoked')
  expect(report).toHaveBeenCalledTimes(2)
  sender.close()
  view.unmount()
  expect(vi.getTimerCount()).toBe(0)
})

it.each(['free', 'sync'] as Group['mode'][])('links real floating interactions in a %s group to one speaker', async mode => {
  const { setup, options, pet, line } = fixture()
  nativeScene()
  const group = { mode, copies: [1] }
  // The house and floating window must agree on the shared original's members.
  const grouped = { ...options, groups: { [pet.id]: group } }
  const host = {
    list: async () => [], show: vi.fn(), watch: vi.fn(), drag: vi.fn(async () => {}),
    profiles: { list: vi.fn(), update: vi.fn(), recover: vi.fn(),
      visual: async () => ({ ...pet, group }), watch: async () => () => {} },
  }
  const { rerender } = setup(grouped)
  await advance()
  render(<FloatingPet pet={pets[0]} host={host} />)
  await advance()
  const text = () => screen.getByRole('status').textContent
  const member = () => screen.getByRole('button', { name: '摸摸小白副本 1的头' })
  const menu = () => fireEvent.contextMenu(member())
  expect(text()).toBe('summon 台词')
  expect(line).toHaveBeenCalledOnce()
  fireEvent.click(member())
  await advance()
  expect(text()).toBe('head 台词')
  expect(Array.from(document.querySelectorAll('canvas'), c => c.dataset.action))
    .toEqual([mode === 'free' ? 'idle' : 'talking', 'talking'])
  menu()
  await advance(15_000)
  fireEvent.click(screen.getByText('抛球'))
  await advance()
  expect(text()).toBe('play 台词')
  menu()
  fireEvent.mouseDown(screen.getByTitle('按住名牌拖动'), { button: 0 })
  await advance(400)
  expect(text()).toBe('land 台词')
  menu()
  fireEvent.click(screen.getByText('打个盹'))
  await advance(1500)
  await advance(10500)
  expect(text()).toBe('呼噜呼噜…')
  expect(line.mock.calls.map(call => call[2].scene)).toEqual(['summon', 'head', 'play', 'land'])
  menu()
  fireEvent.click(screen.getByText('叫醒'))
  // This fixture has no painted canvas receipts. Let each wake phase
  // complete its fallback deadline before starting the idle clock.
  await advance(1300)
  await advance(1500)
  await advance(900)
  await advance(9999)
  expect(text()).toBe('')
  await advance(1)
  expect(text()).toBe('idle 台词')
  expect(line.mock.calls.map(call => call[2].scene)).toEqual(['summon', 'head', 'play', 'land', 'idle'])
  expect(JSON.stringify(Channel.sent)).not.toMatch(/private-token|secret-account|lib-sample/)
  rerender({ ...grouped, muted: true })
  expect(text()).toBe('')
  fireEvent.click(member())
  await advance()
  expect(text()).toBe('再摸一下！')
})

it('sends a single action and no line or voice to the floating view when all books are disabled', async () => {
  const { setup, options, pet, line, loadBook } = fixture()
  const {report}=nativeScene(0)
  report.mockImplementation(async(_pet,kind,id)=>kind==='pet.head'?
    proposal(id,'head',{action:'restored',line:undefined,libraryId:undefined}):undefined)
  const local = { ...pet, dialogue: { ...pet.dialogue, libraryId: 'none' },
    behavior: { events: { head: { action: 'restored', cooldown: 5 }, play: { enabled: false } } } }
  setup({ ...options, pets: [local] })
  const host = {
    list: async () => [], show: vi.fn(), watch: vi.fn(), drag: vi.fn(async () => {}),
    profiles: { list: vi.fn(), update: vi.fn(), recover: vi.fn(),
      visual: async () => local, watch: async () => () => {} },
  }
  render(<FloatingPet pet={pets[0]} host={host} />)
  await advance()
  const member = screen.getByRole('button', { name: '摸摸小白的头' })
  fireEvent.click(member)
  fireEvent.click(member)
  await advance()
  expect(document.querySelector('canvas')?.dataset.action).toBe('restored')
  expect(screen.getByRole('status').textContent).toBe('')
  fireEvent.contextMenu(member)
  await advance()
  fireEvent.click(screen.getByText('抛球'))
  await advance()
  expect(screen.getByRole('status').textContent).toBe('看我接球！')
  expect(Channel.sent.filter(data => (data as { type?: string }).type === 'show')).toHaveLength(1)
  expect(loadBook).not.toHaveBeenCalled()
  expect(line).not.toHaveBeenCalled()
})

it('uses the floating owner visibility, deduplicates delivery and releases the local bridge', async () => {
  const {mind}=nativeScene()
  const { pet, options, line } = fixture()
  let visible = true
  const listeners = new Set<() => void>()
  const env = {
    ...pageEnvironment, visible: () => visible,
    watch(change: () => void) { listeners.add(change); return () => { listeners.delete(change) } },
    channel: () => new BroadcastChannel('standalone-test'),
  }
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
  const stopLine = vi.fn()
  const api = { loadBook: options.api!.loadBook, readAudio: options.api!.readAudio }
  const window = new BroadcastChannel('standalone-test')
  const setup = renderHook(() => useSingleScene({
    reminders: true, speech: { phase: 'idle', line, stopLine }, voiceRevision: 1, muted: false, busy: false, api,
  }, { pet, mind, open: true, blocked: false, libraryId: library.id }), {
    wrapper: ({ children }) => <RuntimeEnvironment.Provider value={env}>{children}</RuntimeEnvironment.Provider>,
  })
  await advance()
  expect(line).toHaveBeenCalledOnce()
  const head = { type: 'gesture', scene: 'head', stage: 'head', member: 0, eventId: 'event-1',
    at: env.now(), expires: env.now() + 3000 }
  await act(async () => window.postMessage(head))
  await act(async () => window.postMessage(head))
  await act(async () => window.postMessage({ ...head, member: 1 }))
  await act(async () => window.postMessage({ ...head, eventId: 'expired', at: env.now() - 4000, expires: env.now() - 1000 }))
  await act(async () => window.postMessage({ ...head, eventId: 'future', at: env.now() + 17 }))
  expect(line).toHaveBeenCalledTimes(2)
  visible = false
  act(() => listeners.forEach(fn => fn()))
  expect(setup.result.current.cue).toBeUndefined()
  expect(stopLine).toHaveBeenCalledWith(pet.id)
  const claim = vi.fn(() => true)
  expect(setup.result.current.celebrate({ cast: [{ id: pet.id }], action: 'happy', message: '喝水', ornament: 'none' }, claim)).toBe(false)
  expect(claim).not.toHaveBeenCalled()
  await advance(60_000)
  visible = true
  act(() => listeners.forEach(fn => fn()))
  await advance(9999)
  expect(line).toHaveBeenCalledTimes(2)
  await advance(1)
  expect(line).toHaveBeenCalledTimes(3)
  setup.unmount()
  window.close()
  expect(listeners.size).toBe(0)
  expect(vi.getTimerCount()).toBe(0)
})

it('deduplicates phase updates across copies and lets a collision retire a late throw before audio', async () => {
  const { pet, line, loadBook } = fixture()
  const {mind,report}=nativeScene()
  let release!: (plan:Plan) => void
  report.mockImplementation(async(_pet,kind,id,detail)=>{
    if (kind!=='pet.interaction') return
    if (detail?.stage==='release') return new Promise<Plan>(resolve=>{release=resolve})
    return proposal(id,'land',{action:'idle',line:phrase('land',{text:detail?.stage==='collision'?'撞到了！':'醒啦。'})})
  })
  const api = { loadBook, readAudio: vi.fn() }
  const stopLine = vi.fn()
  const bus = pageEnvironment.channel(pet.id, pet.revision)!
  const target = { pet, mind, open: true, blocked: false, libraryId: library.id }
  const view = renderHook(() => useSingleScene({
    api, speech: { phase: 'idle', line, stopLine }, muted: false, busy: false, voiceRevision: 0,
  }, target))
  await advance()
  const detail = (stage: string, eventId: string, member = 0) => ({
    type: 'interaction', stage, eventId, member, at: Date.now(), expires: Date.now() + 1200, round: 3,
  })
  await act(async () => {
    bus.postMessage({ type: 'state', blocked: true, hardBlocked: false })
    bus.postMessage(detail('release', 'throw'))
    bus.postMessage(detail('collision', 'hit'))
    bus.postMessage(detail('collision', 'copy', 1))
    release(proposal('old','play'))
  })
  expect(line).toHaveBeenCalledTimes(1)
  expect(view.result.current.cue).toMatchObject({ message: '撞到了！', action: 'idle' })
  expect(Channel.sent).toContainEqual(expect.objectContaining({ type: 'show', member: 0, textOnly: true, interactionId: 'hit' }))
  await act(async () => {
    bus.postMessage(detail('collision', 'again'))
    bus.postMessage({ ...detail('sleep-call', 'old'), expires: Date.now() })
    bus.postMessage({ ...detail('sleep-call', 'invalid'), hotspot: 'bad key' })
    bus.postMessage({ type: 'state', blocked: true, hardBlocked: true })
    bus.postMessage(detail('sleep-call', 'paused'))
  })
  expect(line).toHaveBeenCalledTimes(1)
  expect(view.result.current.cue).toBeUndefined()
  await act(async () => {
    bus.postMessage({ type: 'state', blocked: true, hardBlocked: false })
    bus.postMessage(detail('sleep-call', 'wake'))
  })
  expect(view.result.current.cue?.message).toBe('醒啦。')
  await act(async () => bus.postMessage({ type: 'retire', eventId: 'wake' }))
  expect(view.result.current.cue).toBeUndefined()
  bus.close()
})

it('routes the same visible hotspot to independent libraries and ignores a stale revision', async () => {
  const { pet, options, setup, line } = fixture()
  const other = { ...pet, id: 'pet-two', dialogue: { ...pet.dialogue, libraryId: 'other' } }
  const {mind,report}=nativeScene()
  subscriptions.set(other.id,mind)
  report.mockImplementation(async(owner,kind,id)=>{
    if (kind!=='pet.head') return
    const libraryId=owner.id===pet.id?library.id:'other'
    return proposal(id,'head',{action:'idle',textOnly:true,libraryId,line:phrase('head',{hotspot:'ear',text:libraryId})})
  })
  const view = setup({ ...options, pets: [pet, other], open: [pet.id, other.id] })
  const a = pageEnvironment.channel(pet.id, pet.revision)!
  const b = pageEnvironment.channel(other.id, other.revision)!
  const touched = { type: 'gesture', scene: 'head', stage: 'head', hotspot: 'ear', member: 0, eventId: 'tap',
    at: Date.now() + 4, expires: Date.now() + 3004 }
  await advance()
  await act(async () => {
    a.postMessage(touched)
    b.postMessage(touched)
  })
  expect(view.result.current.cues[pet.id]).toMatchObject({ message: library.id, action: 'idle' })
  expect(Channel.sent).toContainEqual(expect.objectContaining({ type: 'show', message: library.id, textOnly: true }))
  expect(view.result.current.cues[other.id]?.message).toBe('other')
  view.rerender({ ...options, pets: [{ ...pet, revision: 9 }], open: [pet.id] })
  await act(async () => a.postMessage({ ...touched, eventId: 'old' }))
  expect(line).toHaveBeenCalledTimes(2)
  expect(view.result.current.cues[pet.id]).toBeUndefined()
  a.close()
  b.close()
})

for (const [kind, scene, event, ttl] of [
  ['head', 'head', 'pet.head', 3000], ['body', 'play', 'pet.interaction', 1200],
] as const) {
  const spot: Hotspot = { id: kind === 'head' ? 'ear' : 'tail', base: kind, action: 'core:idle',
    x: .3, y: kind === 'head' ? .2 : .7, width: .3, height: .2, firstFrame: 1, lastFrame: 1,
    shape: 'rect', accepts: ['touch'], priority: 1 }
  const selected = (id: string) => proposal(id, scene, { action: 'idle', textOnly: true, member: 0,
    line: phrase(scene, { stage: kind, hotspot: spot.id, voice: 'audio', text: '一颗星' }) })
  async function receiver() {
    Channel.paint = false // Only a committed window caption may acknowledge the proposal.
    const { pet, line, options } = fixture()
    const { mind, report, receipt } = nativeScene(0)
    const dispatch = vi.spyOn(window, 'dispatchEvent')
    const results = () => dispatch.mock.calls.flatMap(([entry]) => entry.type === 'ai-fairy:touch-check'
      ? [(entry as CustomEvent<{ serial: number; result: string; offsetMs?: number }>).detail] : [])
    const target = { pet, mind, open: true, blocked: false, libraryId: library.id }
    const speech = { phase: 'idle' as const, line, stopLine: vi.fn() }
    const house = renderHook(({ busy, muted }) => useSingleScene({
      api: options.api, speech, muted, busy, voiceRevision: 1,
    }, target), { initialProps: { busy: false, muted: false } })
    report.mockImplementation(async (_, name, id, detail) =>
      name === event && detail?.hotspot === spot.id && detail.stage === kind ? selected(id) : undefined)
    await advance()
    report.mockClear()
    return { pet, report, line, receipt, house, results }
  }

  it.each(localDeadlineCases)(kind + ' pointer-to-paint at sender offset %i ms', async (delta, accepted) => {
    const { pet, report, line, receipt, results } = await receiver()
    const host = { list: vi.fn(), show: vi.fn(), watch: vi.fn(), drag: vi.fn(),
      profiles: { list: vi.fn(), update: vi.fn(), recover: vi.fn(),
        visual: async () => pet, watch: async () => () => {} } }
    const windowEnv = { ...pageEnvironment, now: () => Date.now() + delta }
    const view = render(<RuntimeEnvironment.Provider value={windowEnv}>
      <FloatingPet pet={pets[0]} host={host} />
    </RuntimeEnvironment.Provider>)
    await advance()
    const button = view.container.querySelector<HTMLButtonElement>('[data-member="0"]')!
    const canvas = button.querySelector('canvas')!
    Object.defineProperties(button, { clientWidth: { value: 100 }, clientHeight: { value: 100 } })
    vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 100, 100))
    const pixels = new Uint8ClampedArray(10 * 4).fill(255, 4 * 4)
    const paint = (frame: number) => setFrame(canvas, {
      aspect: 1, regions: [], rect: { x: 0, y: 0, width: 1, height: 1 },
      hotspotAt: (x, y) => hotspotAt([spot], x, y, 'core:idle', frame),
      alphaAt: x => x < .4 ? 0 : 255, mask: () => ({ width: 10, height: 1, data: pixels }), copyTo() {},
    })
    const tap = (clientX: number, end = 1) => {
      paint(1)
      const mouse = { pointerType: 'mouse', pointerId: 1, button: 0, isPrimary: true, detail: 1,
        clientX, clientY: kind === 'head' ? 30 : 80 }
      fireEvent.pointerDown(button, { ...mouse, buttons: 1 })
      paint(end)
      fireEvent.pointerUp(button, mouse)
      fireEvent.click(button, mouse)
    }
    tap(35)
    tap(45, 2)
    await advance()
    expect(report, 'transparent hole or changed hotspot').not.toHaveBeenCalled()
    expect(results().map(e => e.result)).toEqual(['miss', 'miss'])
    tap(45)
    await advance()
    const messages = (type: string) => Channel.sent.filter(m => (m as { type: string }).type === type)
    const incoming = messages(kind === 'head' ? 'gesture' : 'interaction')
    expect(incoming).toHaveLength(1)
    expect(incoming[0]).toMatchObject({ at: Date.now() + delta, expires: Date.now() + delta + ttl,
      hotspot: spot.id, stage: kind, member: 0 })
    const count = accepted ? 1 : 0
    expect(report).toHaveBeenCalledTimes(count)
    expect(messages('show')).toHaveLength(count)
    expect(messages('painted')).toHaveLength(count)
    expect(receipt.mock.calls.map(c => c[2])).toEqual(accepted ? ['playing'] : [])
    expect(line).toHaveBeenCalledTimes(count)
    const [, , sent, ...house] = results()
    expect(sent).toEqual({ serial: expect.any(Number), result: 'sent', offsetMs: undefined })
    expect(house).toEqual((accepted ? ['received', 'shown', 'painted'] : ['future'])
      .map(result => ({ serial: sent!.serial, result, offsetMs: delta })))
    if (accepted) {
      expect(report.mock.calls[0]?.[2]).toBe((incoming[0] as { eventId: string }).eventId)
      expect(within(view.container).getByRole('status').textContent).toBe('一颗星')
    }
  })

  it(kind + ' refuses missing clocks, other members, duplicates and late paints without a second decision', async () => {
    const { pet, report, receipt, line, house, results } = await receiver()
    const bus = pageEnvironment.channel(pet.id, pet.revision)!
    const at = Date.now() + 4
    const data = { type: kind === 'head' ? 'gesture' : 'interaction', stage: kind,
      ...(kind === 'head' ? { scene } : { round: 1 }), hotspot: spot.id, member: 0,
      eventId: 'once', at, expires: at + ttl }
    await act(async () => {
      for (const patch of [{ at: undefined }, { expires: undefined }, { revision: pet.revision - 1 },
        { source: 'house' }, { phase: 'renew' }, { member: 1 }, { hotspot: 'bad key' },
        { expires: at + ttl + 1 }, { at: Date.now() - ttl, expires: Date.now() }]) {
        bus.postMessage({ ...data, ...patch })
      }
    })
    expect(report).not.toHaveBeenCalled()
    await act(async () => { bus.postMessage(data); bus.postMessage(data) })
    expect(report).toHaveBeenCalledTimes(1)
    const cue = house.result.current.cue!
    expect(cue.message).toBe('一颗星')
    expect(results().map(entry => entry.result)).toContain('duplicate')
    await advance(ttl)
    expect(house.result.current.cue).toBeUndefined()
    const shown = Channel.sent.find(m => (m as { type: string }).type === 'show') as { round: number }
    await act(async () => bus.postMessage({ type: 'painted', round: shown.round, action: 'idle' }))
    expect(receipt.mock.calls.map(c => c[2])).toEqual(['cancelled'])
    expect(line).not.toHaveBeenCalled()
    house.rerender({ busy: false, muted: true })
    await act(async () => bus.postMessage({ ...data, at: Date.now(), expires: Date.now() + ttl, eventId: 'muted', round: 2 }))
    expect(report).toHaveBeenCalledTimes(1)
    bus.close()
  })

  it(kind + ' rejects a late selection, a short work interruption and a reply for a different member', async () => {
    const { pet, report, line, receipt, results } = await receiver()
    const env = { ...pageEnvironment, now: () => Date.now() + 16 }
    const surface = renderHook(() => {
      const work = useWindowReaction(pet, false)
      return useWindowLines(pet, true, !!work)
    }, { wrapper: ({ children }) => <RuntimeEnvironment.Provider value={env}>{children}</RuntimeEnvironment.Provider> })
    const tap = () => act(async () => surface.result.current.gesture(kind, 0, false, spot.id))
    const work = new BroadcastChannel('ai-fairy:reactions:v1')
    const update = (action: string) => act(() => work.postMessage({ id: pet.id, revision: pet.revision, action }))
    for (const cause of ['expired', 'work', 'member']) {
      let resolve!: () => void
      report.mockImplementationOnce(async (_, __, id) => new Promise(done => {
        const choice = selected(id)
        if (cause === 'member') choice.single!.member = 1
        resolve = () => done(choice)
      }))
      await tap()
      if (cause === 'expired') await advance(ttl)
      if (cause === 'work') {
        update('work-thinking')
        await advance(60)
        update('clear')
      }
      await act(async () => resolve())
      expect(surface.result.current.cue).toBeUndefined()
    }
    work.close()
    expect(results().map(e => e.result)).toEqual(['sent', 'received', 'expired',
      'sent', 'received', 'cancelled', 'sent', 'received', 'cancelled'])
    expect(receipt.mock.calls.map(c => c[2])).toEqual(['cancelled', 'cancelled', 'cancelled'])
    expect(line).not.toHaveBeenCalled()
  })

  it(kind + ' cancels a slow native selection at the adjusted deadline and never clears the next caption', async () => {
    const { pet, report, line, receipt, results } = await receiver()
    let resolve!: () => void
    report.mockImplementationOnce(async (_, __, id) =>
      new Promise(done => { resolve = () => done(selected(id)) }))
    const env = { ...pageEnvironment, now: () => Date.now() + 16 }
    const surface = renderHook(() => useWindowLines(pet, true, false), {
      wrapper: ({ children }) => <RuntimeEnvironment.Provider value={env}>{children}</RuntimeEnvironment.Provider>,
    })
    const tap = () => act(async () => surface.result.current.gesture(kind, 0, false, spot.id))
    await tap()
    await advance(ttl - 1)
    await tap()
    expect(surface.result.current.cue?.message).toBe('一颗星')
    await advance(1)
    await act(async () => resolve())
    report.mockResolvedValueOnce(undefined)
    await tap()
    expect(results().map(e => e.result)).toEqual(['sent', 'received', 'sent', 'received', 'shown', 'painted', 'expired', 'sent', 'received', 'unselected'])
    expect(surface.result.current.cue?.message).toBe('一颗星')
    expect(line).toHaveBeenCalledTimes(1)
    expect(receipt.mock.calls.map(c => c[2])).toEqual(['playing', 'cancelled'])
  })
}

it('keeps the first painted caption with its voice when a second poke is rejected during a slow plan', async () => {
  Channel.paint = false // The actual window hook confirms the caption.
  const { pet, setup, line, loadBook } = fixture()
  const { report, receipt } = nativeScene()
  const text = '袖口沾了颗星。'
  const result = (id: string) => proposal(id,'play',{action:'idle',textOnly:true,
    line:phrase('play',{stage:'body',hotspot:'sleeve',voice:'audio',text})})
  let release!: () => void
  let seen = 0
  report.mockImplementation(async (_pet, kind, id) => {
    if (kind !== 'pet.interaction') return
    if (++seen === 1) return new Promise<Plan>(resolve => { release = () => resolve(result(id)) })
    if (seen === 2 || seen === 4) return
    return result(id)
  })
  const house = setup()
  const surface = renderHook(() => useWindowLines(pet, true, false))
  await advance()
  const poke = () => act(() => surface.result.current.gesture('body', 0, false, 'sleeve'))
  poke()
  await advance(100)
  poke()
  await advance()
  expect(seen).toBe(2)
  expect(line).not.toHaveBeenCalled()
  await act(async () => release())
  expect(line).toHaveBeenCalledTimes(1)
  expect(house.result.current.cues[pet.id]?.message).toBe(text)
  expect(surface.result.current.cue?.message).toBe(text)
  await advance(550)
  poke()
  await advance()
  expect(line).toHaveBeenCalledTimes(2)
  expect(receipt.mock.calls.filter(call=>call[2]==='playing')).toHaveLength(2)
  poke()
  await advance()
  expect(surface.result.current.cue?.message).toBe(text)
  surface.unmount()
  await advance()
  expect(house.result.current.cues[pet.id]).toBeUndefined()
  expect(receipt.mock.calls.at(-1)?.[2]).toBe('cancelled')
  expect(loadBook).not.toHaveBeenCalled()
})

it.each(['head', 'body'] as const)('keeps a native %s reply on rejected repeats and sends each member and hotspot', async kind => {
  Channel.paint = false
  const { options, pet, setup, line } = fixture()
  const {report} = nativeScene()
  const visual = { ...pet, group: { mode: 'free' as const, copies: [1] } }
  const scene = kind === 'head' ? 'head' : 'play'
  // The native test covers the clock boundary. Every pointer fact goes to Rust.
  const accepted = [true,false,true,false,false,true,false]
  report.mockImplementation(async (_pet, event, id, detail) => {
    if (event !== (kind === 'head' ? 'pet.head' : 'pet.interaction') || !accepted.shift()) return
    return proposal(id,scene,{action:'idle',textOnly:true,member:detail?.member,
      line:phrase(scene,{stage:kind,hotspot:detail?.hotspot,voice:'audio',text:detail?.hotspot})})
  })
  setup({ ...options, pets: [visual] })
  const surface = renderHook(() => useWindowLines(visual, true, false))
  await advance()
  const tap = async (member: number, hotspot='star', shown=member, message=hotspot) => {
    await act(async () => surface.result.current.gesture(kind, member, false, hotspot))
    await advance(100)
    expect(surface.result.current.cue).toMatchObject({ member: shown, message })
    expect(report.mock.calls.at(-1)?.[3]).toMatchObject({member,hotspot,stage:kind})
  }
  await tap(0)
  await tap(0)
  expect(line).toHaveBeenCalledTimes(1)
  await tap(1)
  await tap(1)
  expect(line).toHaveBeenCalledTimes(2)
  await tap(0,'star',1) // Rejected even though another member spoke in between.
  expect(line).toHaveBeenCalledTimes(2)
  await tap(0,'ear')
  await tap(0,'star',0,'ear')
  expect(line).toHaveBeenCalledTimes(3)
  expect(accepted).toEqual([])
})

it('keeps a delayed body caption when a rejected head tap follows on another member', async () => {
  Channel.paint = false
  const { options, pet, setup, line } = fixture()
  const { report, receipt } = nativeScene()
  const visual = { ...pet, group: { mode: 'free' as const, copies: [1] } }
  let release!: () => void
  let heads = 0
  report.mockImplementation(async (_pet, kind, id) => {
    if (kind === 'pet.head' && ++heads === 1) {
      return proposal(id,'head',{action:'idle',textOnly:true,member:0,line:phrase('head',{hotspot:'ear'})})
    }
    if (kind === 'pet.interaction') return new Promise<Plan>(resolve => {
      release = () => resolve(proposal(id,'play',{action:'idle',member:1,
        line:phrase('play',{stage:'body',hotspot:'star',voice:'audio'})}))
    })
  })
  setup({ ...options, pets: [visual] })
  const surface = renderHook(() => useWindowLines(visual, true, false))
  await advance()
  const tap = (kind: 'head' | 'body', member: number, hotspot: string) =>
    act(async () => surface.result.current.gesture(kind, member, false, hotspot))
  await tap('head',0,'ear')
  await tap('body',1,'star')
  await tap('head',0,'ear')
  expect(heads).toBe(2)
  expect(surface.result.current.cue).toMatchObject({ member: 0, message: 'head 台词' })
  expect(receipt.mock.calls.map(call=>call[2])).toEqual(['playing'])
  await act(async () => release())
  expect(surface.result.current.cue).toMatchObject({ member: 1, message: 'play 台词' })
  expect(receipt.mock.calls.map(call=>call[2])).toEqual(['playing','cancelled','playing'])
  expect(line).toHaveBeenCalledTimes(2)
})

it.each(['head', 'land'] as const)('retires a slow %s plan even if the busy interval ends before it resolves', async scene => {
  const { pet, options, setup, line } = fixture()
  const {report,receipt} = nativeScene()
  let release!: () => void
  let first = true
  report.mockImplementation(async (_pet, kind, id) => {
    if (kind !== 'pet.' + scene) return
    const next = proposal(id,scene,{line:phrase(scene,{stage:scene,voice:'audio',cooldown:10})})
    if (!first) return next
    first = false
    return new Promise<Plan>(resolve => { release = () => resolve(next) })
  })
  const view = setup()
  const surface = renderHook(() => useWindowLines(pet, true, false))
  await advance()
  const touch = () => act(() => surface.result.current.gesture(scene, 0, scene === 'land'))
  touch()
  view.rerender({ ...options, busy: true })
  await advance(60)
  view.rerender(options)
  await act(async () => release())
  expect(receipt.mock.calls.map(call=>call[2])).toEqual(['cancelled'])
  expect(line).not.toHaveBeenCalled()
  expect(surface.result.current.cue).toBeUndefined()
  touch()
  await advance()
  expect(line).toHaveBeenCalledTimes(1)
  expect(surface.result.current.cue?.message).toBe(scene + ' 台词')
})
