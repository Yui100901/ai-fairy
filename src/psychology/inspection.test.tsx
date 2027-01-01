// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { invoke } from '@tauri-apps/api/core'
import { Workbench } from '../App'
import { setFrame } from '../appearance/frame'
import { useTouchPsychology } from '../pet/touchPsychology'
import { useWindowLines } from '../pet/lines'
import { defaults, type Profile } from '../profiles/model'
import { standard } from '../social/model'
import { studioApi } from '../studio/api'
import { defaultStudio } from '../studio/model'
import slow from '../../schemas/psychology/slow-warmup.json'
import { emotionKeys, traitKeys } from './config'
import './Debugger'
import './Author'

vi.mock('@tauri-apps/api/core', async original => ({
  ...await original<object>(), invoke: vi.fn(), isTauri: () => true,
}))
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {} }))
vi.mock('../appearance/Fairy', () => ({ Fairy: () => <span /> }))

type Message = { type: string; eventId?: string; at?: number; expires?: number; round?: number }
class Bus {
  static channels = new Set<Bus>()
  static lines: Message[] = []
  static senderLead = 0
  constructor(readonly name: string) { Bus.channels.add(this) }
  onmessage?: (e: MessageEvent) => void
  postMessage(data: Message) {
    if (data.type === 'gesture' && data.at !== undefined && data.expires !== undefined && Bus.senderLead) {
      data = { ...data, at: data.at + Bus.senderLead, expires: data.expires + Bus.senderLead }
    }
    if (this.name.startsWith('ai-fairy:lines:')) Bus.lines.push(data)
    for (const other of Bus.channels) if (other !== this && other.name === this.name)
      other.onmessage?.(new MessageEvent('message', { data }))
  }
  close() { Bus.channels.delete(this) }
}

const trace: { serial: number; result: string; offsetMs?: number }[] = []
const record = (event: Event) => { trace.push((event as CustomEvent).detail) }

beforeEach(() => {
  window.addEventListener('ai-fairy:touch-check', record)
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) { this.open = true },
    close(this: HTMLDialogElement) { this.open = false },
  })
  vi.stubGlobal('BroadcastChannel', Bus)
  vi.useFakeTimers()
  vi.setSystemTime(1_800_000_000_000)
})
afterEach(() => {
  window.removeEventListener('ai-fairy:touch-check', record)
  trace.length = 0
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
  Bus.lines = []
  Bus.senderLead = 0
  expect(Bus.channels.size).toBe(0)
})

const advance = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
const switchPage = (name: string) => fireEvent.click(screen.getByRole('button', { name, pressed: false }))
const select = (id: string) => fireEvent.change(screen.getByLabelText('调试对象'), { target: { value: id } })

async function setup() {
  const snapshot = { ...defaults(), studio: defaultStudio() }
  const [a, b] = snapshot.pets as [Profile, Profile]
  b.appearance = a.appearance
  const versions = new Map<string, number>()
  const revision = (id: string) => id === a.id ? 7 : 12
  const watch = async () => () => {}
  const host = {
    life: true, list: async () => [a.id, b.id], watch, drag: vi.fn(), show: vi.fn(),
    profiles: { watch, list: async () => snapshot, visual: async () => a, update: vi.fn(), editStudio: vi.fn(), recover: vi.fn() },
    studio: { ...studioApi, solo: undefined, listPacks: async () => [], listBooks: async () => [] },
  }
  // Only the IPC boundary is scripted. Rust checks selection and cooldowns
  // with the same clocks in live_projection_preserves_real_head_decisions.
  const facts: { id: string; eventId: string; revision: number; kind: string }[] = []
  const receipts: { decisionId: string; stage: string }[] = []
  vi.mocked(invoke).mockImplementation(async (command, input) => {
    const args = input as typeof facts[number] & typeof receipts[number]
    const id = args?.id
    const version = versions.get(id) ?? 0
    const rev = revision(id)
    switch (command) {
      case 'desktop_life': return { storage: true, pairs: [], config: {
        mode: 'off', revision: 1, reduced: false, pauseUntil: 0, memory: false, experimental: false, exclusions: [],
        pets: { [a.id]: standard, [b.id]: standard }, abilities: {},
      } } as never
      case 'read_psychology_presets': return { revision: 1, presets: [] } as never
      case 'read_psychology': return { enabled: true, revision: rev, local: { tracking: true }, module: slow } as never
      case 'query_action_catalog': return { revision: 3, items: [] } as never
      case 'open_psychology': return { enabled: true, revision: rev, catalogRevision: 3, idleMs: 0 } as never
      case 'report_psychology_fact':
        if (args.kind === 'pet.summon') return
        facts.push(args)
        versions.set(id, version + 1)
        if (args.kind.startsWith('touch.')) return {
          kind: args.kind, version: version + 1, revision: rev, catalogRevision: 3, reason: 'selected',
          single: { touch: { round: 1, count: version + 1, quick: 0, remainingMs: 1000, announce: false } },
        } as never
        return { kind: args.kind, version: version + 1, revision: rev, catalogRevision: 3,
          reason: 'selected', decisionId: args.eventId, single: { action: 'touched' } } as never
      case 'acknowledge_psychology':
        receipts.push(args)
        return true as never
      case 'read_psychology_state': return { revision: rev, version, now: Date.now(), traces: [],
        state: { owner: id, at: Date.now(), revision: rev, version, recent: [], origins: [], needs: {}, active: [],
          traits: Object.fromEntries(traitKeys.map(key => [key, 50])),
          emotion: Object.fromEntries(emotionKeys.map(key => [key, 0])), mood: { valence: 0, arousal: 20 } },
      } as never
      default: throw Error(command)
    }
  })
  const ui = render(<Workbench host={host} />)
  await advance()
  const windows = [a, b].map(p => renderHook(() => useWindowLines(p, true, false)))
  const canvas = document.createElement('canvas')
  ui.container.append(canvas)
  setFrame(canvas, { aspect: 1, regions: [], rect: { x: 0, y: 0, width: 1, height: 1 }, alphaAt: () => 255, copyTo() {} })
  const tap = async (index = 0, kind: 'head' | 'body' | 'land' = 'head') => {
    const view = windows[index]!
    await act(async () => view.result.current.gesture(kind))
    await advance()
    return view.result.current
  }
  const paint = async (index = 0) => {
    const view = windows[index]!
    await act(async () => { view.result.current.paint(canvas); view.result.current.paint(canvas) })
  }
  const open = async (entry: string) => {
    if (entry === 'profile') {
      click('设置小白')
      fireEvent.change(screen.getByLabelText('昵称'), { target: { value: '未保存草稿' } })
      fireEvent.click(screen.getByRole('tab', { name: '互动' }))
      click('查看心理状态')
    } else {
      click('精灵工作台')
      switchPage('心理与行为')
      await advance()
      switchPage('发布与应用')
      fireEvent.change(screen.getByLabelText('配方名称'), { target: { value: '未保存草稿' } })
      switchPage('心理状态调试器')
      select(a.id)
    }
    await advance()
    expect(screen.getByText(/状态 0 · 取样/)).toBeTruthy()
  }
  return { ui, host, facts, receipts, tap, paint, open, a, b }
}

it.each(['closed', 'profile', 'studio', 'profile frozen', 'studio frozen'])(
  'routes a real window head gesture once with the same saved revision, choice and paint when %s', async mode => {
    const { open, tap, paint, facts, receipts, a } = await setup()
    if (mode !== 'closed') await open(mode.split(' ')[0]!)
    const frozen = mode.endsWith('frozen')
    if (frozen) click('冻结视图')
    const cue = (await tap()).cue
    expect(cue?.action).toBe('touched')
    const emitted = Bus.lines.filter(e => e.type === 'gesture')
    expect(emitted).toHaveLength(1)
    expect(emitted[0]).toMatchObject({ at: Date.now(), expires: Date.now() + 3000 })
    const eventId = emitted[0]!.eventId!
    const serial = Number.parseInt(eventId.replaceAll('-', '').slice(0, 12), 16)
    expect(trace.map(t => t.result)).toEqual(['sent', 'received', 'shown'])
    expect(facts).toMatchObject([{ id: a.id, revision: 7, eventId, kind: 'pet.head' }])
    expect(receipts).toHaveLength(0)
    await paint()
    expect(Bus.lines.filter(e => e.type === 'painted')).toEqual([expect.objectContaining({ round: cue?.round })])
    if (frozen) {
      expect(screen.getByText(/状态 0 · 取样/)).toBeTruthy()
      click('继续更新')
    }
    if (mode !== 'closed') {
      for (let i = 0; i < 3; i++) {
        click('刷新现场')
        await advance()
        expect(screen.getByText(/状态 1 · 取样/)).toBeTruthy()
      }
    }
    await advance(3500)
    expect(facts).toHaveLength(1)
    expect(trace.map(t => t.result)).toEqual(['sent', 'received', 'shown', 'painted'])
    expect(trace.every(t => t.serial === serial)).toBe(true)
    expect(JSON.stringify(facts)).not.toContain('未保存草稿')
    expect(vi.mocked(invoke).mock.calls.some(([name]) => name === 'save_psychology')).toBe(false)
    expect(receipts).toMatchObject([{ decisionId: eventId, stage: 'playing' }, { decisionId: eventId, stage: 'completed' }])
  },
)

it('keeps both same-look originals independent and suppresses input during editing, trials and recording', async () => {
  const { ui, host, open, a, b, tap, facts } = await setup()
  await open('studio')
  await tap(1)
  expect(facts).toMatchObject([{ id: b.id, revision: 12 }])
  select(b.id)
  await advance()
  expect(screen.getByText(/状态 1 · 取样/)).toBeTruthy()
  await tap()
  expect(facts[1]).toMatchObject({ id: a.id, revision: 7 })
  const debuggerPage = within(screen.getByRole('region', { name: '心理状态调试器' }))
  fireEvent.click(debuggerPage.getByRole('button', { name: '隔离试算', pressed: false }))
  await tap(1)
  fireEvent.click(debuggerPage.getByRole('button', { name: '时间轴与对照', pressed: false }))
  await tap(1)
  switchPage('表单')
  await tap(1)
  switchPage('心理状态调试器')
  await advance()
  ui.rerender(<Workbench host={host} recording />)
  await tap(1)
  expect(facts).toHaveLength(2)
})

it('continues real confirmed pokes and comfort while frozen without replay on resume', async () => {
  const { open, a, facts } = await setup()
  const physical = renderHook(() => useTouchPsychology(a, {
    revision: 7, enabled: true, events: [], idleRate: 1, idleMs: 0, tracking: true, catalogRevision: 3,
  }, undefined, true))
  await open('profile')
  click('冻结视图')
  for (let i = 0; i < 4; i++) {
    await act(async () => { await physical.result.current.touch!('poke') })
    await advance(850)
  }
  await act(async () => { await physical.result.current.touch!('comfort') })
  expect(screen.getByText(/状态 0 · 取样/)).toBeTruthy()
  expect(facts.map(f => f.kind)).toEqual([...Array(4).fill('touch.poke.confirmed'), 'touch.soothe.confirmed'])
  expect(new Set(facts.map(f => f.eventId)).size).toBe(5)
  click('继续更新')
  await advance()
  expect(screen.getByText(/状态 5 · 取样/)).toBeTruthy()
  expect(facts).toHaveLength(5)
})

it('admits the window body path but no landing while observing', async () => {
  const { open, a, facts, tap } = await setup()
  await open('studio')
  await tap(0, 'land')
  await tap(0, 'body')
  const interaction = Bus.lines.find(e => e.type === 'interaction')
  expect(interaction).toMatchObject({ at: Date.now(), expires: Date.now() + 1200 })
  expect(facts).toMatchObject([{
    id: a.id, revision: 7, eventId: interaction?.eventId, kind: 'pet.interaction', detail: { stage: 'body' },
  }])
})

it('keeps the local touch clock limit in effect while the live inspector is frozen', async () => {
  const { open, tap, paint, facts, receipts } = await setup()
  await open('profile')
  click('冻结视图')
  Bus.senderLead = 17
  expect((await tap()).cue).toBeUndefined()
  expect(facts).toHaveLength(0)
  await advance(1600)
  expect(trace.map(t => [t.result, t.offsetMs])).toEqual([['sent', undefined], ['future', 17]])
  Bus.senderLead = 16
  const cue = (await tap()).cue
  expect(cue?.action).toBe('touched')
  expect(facts).toHaveLength(1)
  await paint()
  expect(screen.getByText(/状态 0 · 取样/)).toBeTruthy()
  click('继续更新')
  await advance()
  expect(screen.getByText(/状态 1 · 取样/)).toBeTruthy()
  await advance(3500)
  expect(facts).toHaveLength(1)
  expect(receipts).toMatchObject([{ stage: 'playing' }, { stage: 'completed' }])
})
