// @vitest-environment jsdom
import { afterEach, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { defaults } from '../profiles/model'
import { emptySnapshot } from './repository'
import { clearTraces, readMindState } from './live'
import { initialState, receive } from './engine'
import { trialCopy, trialStep } from './debugger/runTrial'
import { PsychologyDebugger } from './Debugger'
import slow from '../../schemas/psychology/slow-warmup.json'
import type { PsychologyModule } from './config'

vi.mock('./live', async importOriginal => ({...await importOriginal<typeof import('./live')>(), readMindState: vi.fn(), clearTraces: vi.fn()}))
vi.mock('../appearance/catalog', async importOriginal=>({...await importOriginal<typeof import('../appearance/catalog')>(),queryCatalog: async () => ({revision: 16, items: []})}))
const config = slow as PsychologyModule
const [pet, other] = defaults().pets
const snapshot = {revision: 1, module: config, enabled: true, local: {tracking: true}}
const state = initialState(config, pet!.id)
const click = (label: string) => fireEvent.click(screen.getByRole('button', {name: label}))
afterEach(() => { cleanup(); vi.clearAllMocks() })

test('the debugger opens without a live producer, with six local steps and no host calls', () => {
  render(<PsychologyDebugger pet={pet!} visible snapshot={emptySnapshot()}/>)
  click('隔离试算')
  click('运行一步')
  expect(screen.getByText('恐惧 50.7 · 活跃')).toBeTruthy()
  fireEvent.change(screen.getByLabelText('模拟事件'), {target: {value: 'pet.idle'}})
  fireEvent.change(screen.getByLabelText('推进时间（毫秒）'), {target: {value: '30000'}})
  click('运行一步')
  expect(screen.getByText('恐惧 12.675')).toBeTruthy()
  for (let n = 0; n < 6; n++) click('运行一步')
  expect(screen.getAllByRole('article', {hidden: true})).toHaveLength(6)
  expect(readMindState).not.toHaveBeenCalled()
  expect(clearTraces).not.toHaveBeenCalled()
})

test('freeze, filter, copy, switch to an identically named original and dispose', async () => {
  const row = {
    traceId: 'sample', at: 70, source: 'window' as const, kind: 'touch.poke.confirmed' as const,
    before: 0, after: 1, reason: 'perceived', stage: 'event' as const,
    rows: [{id: 'touch', reason: 'locked', metrics: {count: 7, anger: .85}}],
  }
  vi.mocked(readMindState).mockResolvedValue({state, version: 0, now: 200, revision: 1, traces: [row]})
  const view = render(<PsychologyDebugger pet={pet!} visible snapshot={snapshot}/>)
  expect(await screen.findByText(/取样 200/)).toBeTruthy()
  expect(screen.getByText(/生气率 85%/)).toBeTruthy()
  fireEvent.change(screen.getByLabelText('原因或规则'), {target: {value: 'not-present'}})
  expect(screen.getByText(/暂无符合条件/)).toBeTruthy()
  click('冻结视图')
  expect((screen.getByText('刷新现场') as HTMLButtonElement).disabled).toBe(true)
  click('复制脱敏数值到试算')
  click('运行一步')
  expect(state.emotion.fear).toBe(0)
  expect(readMindState).toHaveBeenCalledTimes(1)
  expect(clearTraces).not.toHaveBeenCalled()
  view.rerender(<PsychologyDebugger pet={{...other!, name: pet!.name}} visible snapshot={snapshot}/>)
  await waitFor(() => expect(readMindState).toHaveBeenCalledWith(other!.id))
  expect(screen.queryByText(/取样 200/)).toBeNull()
  expect(screen.queryByText(/85%/)).toBeNull()
  view.rerender(<PsychologyDebugger pet={other!} visible={false} snapshot={snapshot}/>)
  expect(screen.queryByLabelText('心理状态调试器')).toBeNull()
})

test('trial copy strips identifiers, histories and original timeline, preserving the seeded decision', () => {
  const real = receive(state, config, {
    owner: state.owner, kind: 'lift.shake.confirmed', eventId: 'private-event', subject: 'private-contact',
    at: 5000, expires: 6000, phase: 'instant', source: 'window',
  }, 5000).state
  const copy = trialCopy(real, config)
  expect(JSON.stringify(copy)).not.toContain('private-')
  expect(copy.at).toBe(0)
  const input = {kind: 'pet.idle' as const, waitMs: 10, seed: 1, index: 2}
  const expected = trialStep(real, config, input).decision
  const actual = trialStep(copy, config, input).decision
  expect(actual.draw).toBe(expected.draw)
  expect(actual.candidates).toEqual(expected.candidates)
  expect(actual.chosen).toEqual(expected.chosen)
})

test('timeline skips network and playback, shows differences, exports only synthetic data and cleans up', () => {
  vi.useFakeTimers()
  try {
    const view=render(<PsychologyDebugger pet={pet!} visible snapshot={emptySnapshot()}/>)
    click('时间轴与对照')
    fireEvent.click(screen.getByLabelText('固定种子，对照一项参数'))
    click('快进至结尾')
    click('首次分歧 · 第 1 步')
    expect(screen.getByText(/虚拟时间 0 ms/)).toBeTruthy()
    click('第二棒取消')
    click('快进至结尾')
    expect(screen.getAllByText(/接力完成 · 被打断/)).toHaveLength(2)
    fireEvent.click(screen.getByText('合成时间轴 JSON'))
    click('导出合成场景')
    expect((screen.getByLabelText('合成时间轴') as HTMLTextAreaElement).value).not.toContain(pet!.id)
    click('播放')
    const count=vi.getTimerCount()
    view.unmount()
    expect(vi.getTimerCount()).toBeLessThan(count)
    expect(readMindState).not.toHaveBeenCalled()
  } finally {vi.useRealTimers()}
})
