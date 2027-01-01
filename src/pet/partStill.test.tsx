// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react'
import { useLayoutEffect } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Fairy } from '../appearance/Fairy'
import { getFrame } from '../appearance/frame'
import { testPng } from '../appearance/pngFixture'
import { defaults, type InteractionMap } from '../profiles/model'
import { loadMind } from '../psychology/bridge'
import { pageEnvironment, RuntimeEnvironment } from '../runtime/environment'
import { scheduler } from '../runtime/presenter'
import { windowTouch } from '../runtime/windowTouch'
import { memberHit, partSignal } from './gesture'
import { useWindowLines } from './lines'

const invoke = vi.hoisted(() => vi.fn())
vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => true, invoke }))
const owner = { ...defaults().pets[0]!, packId: 'single', revision: 8 }
const map: InteractionMap = {
  zones: { head: 'head', 'red-ear': 'ear-left' },
  gestures: { 'ear-left': ['tap', 'grip'], head: ['tap'] },
}
const ear = { id: 'red-ear', shape: 'ellipse', x: .663, y: .234, width: .126, height: .173,
  base: 'head', priority: 12, accepts: ['touch', 'grip'] }

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    drawImage: vi.fn(), clearRect: vi.fn(), getImageData: () => ({ data: Uint8ClampedArray.of(0, 0, 0, 255) }),
  } as unknown as CanvasRenderingContext2D)
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

type Source = 'png' | 'atomic' | 'cell' | 'cut' | 'wrong pose' | 'missing still' | 'poster' |
  'broken strip' | 'reduced' | 'substitute' | 'animation'

async function show(source: Source, action = 'idle') {
  const cells = ['animation', 'cut', 'broken strip', 'reduced'].includes(source) ? 3 : 1
  const frame = source === 'cut' ? 1 : 0
  const pose = action === 'idle' ? 'core:idle' : action
  vi.stubGlobal('createImageBitmap', async () => ({
    width: source === 'cut' || source === 'animation' ? 720 : 240, height: 240, close() {},
  }))
  invoke.mockImplementation(async (command: string, args: { assetId?: number }) => {
    if (command === 'resolve_pack_action') return {
      requestedAction: source === 'wrong pose' ? 'core:happy' : source === 'png' ? undefined : pose,
      resolvedAction: source === 'png' ? action : pose, regions: [],
      reason: source === 'substitute' ? '未提供专用素材' : undefined,
      hotspots: [
        { ...ear, id: 'head', action: pose, priority: 0, x: .225, y: .146, width: .554, height: .419 },
        { ...ear, action: pose, firstFrame: frame, lastFrame: frame },
      ],
      candidates: [{ kind: source === 'cell' || cells > 1 ? 'strip' : 'still', frameCount: cells, assetId: 0,
        fps: 8, perStrip: cells, hasAudio: false, hasPoster: false,
        ...(source === 'cut' && { cut: { firstFrame: 1, lastFrame: 1, mode: 'hold', markers: [] } }) }],
      posterAvailable: source === 'poster', idleStillId: 1,
    }
    if (command === 'read_pack_still' && (args.assetId !== 0 || !['missing still', 'poster'].includes(source))) return testPng()
    if (command === 'read_pack_strip' && (source === 'cut' || source === 'animation')) return testPng('sheet', cells)
    throw Error('missing')
  })
  const ui = render(<Fairy target="desktop/0" purpose="desktop" appearance={owner.appearance} instanceId={owner.id}
    pose="idle" action={action} packId={owner.packId} size={164} still={source === 'reduced'} />)
  await act(async () => { await vi.advanceTimersByTimeAsync(0) })
  const canvas = ui.container.querySelector('canvas')!
  canvas.getBoundingClientRect = () => new DOMRect(6, 0, 164, 164)
  const hit = (x: number, y: number) => memberHit(canvas, x, y, owner.id, 0, owner.revision, map, action)!
  return { hit, canvas }
}

function lines(override?: string) {
  const bus = { postMessage: vi.fn(), close: vi.fn(), onmessage: (_event: { data: unknown }) => {} }
  const env = { ...pageEnvironment, now: () => 100, channel: () => bus as unknown as BroadcastChannel }
  const result = {} as { current: ReturnType<typeof useWindowLines> }
  function Surface() {
    const state = useWindowLines(owner, true, false)
    useLayoutEffect(() => { result.current = state })
    return <div role="status">{override ?? <span ref={state.bubble} data-line-round={state.cue?.round}>{state.cue?.message}</span>}</div>
  }
  const ui = render(<RuntimeEnvironment.Provider value={env}><Surface /></RuntimeEnvironment.Provider>)
  return { result, bus, env, bubble: ui.container.firstElementChild! }
}

it.each(['png', 'atomic', 'cell', 'cut'] as const)('passes the actual %s hit to a no-library window contact', async source => {
  const { hit, canvas } = await show(source)
  expect(getFrame(canvas)?.fallback).toBe('静态图')
  const { result, bus } = lines()
  const point = hit(123, 52)
  expect(point.hotspot?.id).toBe('red-ear')
  expect(hit(124, 55).partId).toBe('ear-left')
  expect(partSignal(point, map, 'grip')).toEqual({ partId: 'ear-left', gesture: 'grip' })
  act(() => result.current.gesture(point.zone, point.member, false, point.hotspot?.id, undefined,
    partSignal(point, map, 'tap')))
  const request = bus.postMessage.mock.lastCall![0]
  expect(windowTouch(owner, request, 100)).toMatchObject({
    signal: { partId: 'ear-left', gesture: 'tap', stage: 'head', hotspot: 'red-ear' },
  })
})

it('routes an original PNG tap through the house and acknowledges its inline text without a library or active mind', async () => {
  const { hit } = await show('png')
  const { result, bus, env, bubble } = lines()
  const point = hit(123, 52)
  const channel = { close: vi.fn(), postMessage: (data: unknown) => bus.onmessage({ data }) } as unknown as BroadcastChannel
  bus.postMessage.mockImplementation(data => channel.onmessage?.({ data } as MessageEvent))
  const host = scheduler({ ...env, channel: () => channel }, vi.fn())
  const close = host.connect()
  const speech = { phase: 'idle' as const, line: vi.fn(), stopLine: vi.fn() }
  const version = { revision: 3, catalogRevision: 1 }
  const line = { id: 'part-1', scene: 'head', text: '耳尖收到一封信。', voice: 'tts', weight: 1, priority: 0, cooldown: 0 }
  invoke.mockImplementation(async (cmd, { detail, kind }) => {
    if (cmd === 'open_psychology') return { ...version, enabled: false, idleMs: 0, events: [], tracking: false }
    if (cmd === 'acknowledge_psychology') return true
    if (cmd === 'report_psychology_fact' && kind === 'pet.head' && detail.hotspot === 'red-ear' &&
        detail.partId === 'ear-left' && detail.gesture === 'tap') return {
      ...version, decisionId: 'contact', reason: 'selected', kind, version: 1,
      single: { member: 0, textOnly: true, action: 'idle', line,
        part: { partId: 'ear-left', gesture: 'tap', ruleId: 'part-rule-1', inline: true } },
    }
  })
  const mind = await loadMind(owner)
  host.configure({ speech, voiceRevision: 0, muted: false, busy: false }, [{ pet: owner, open: true, blocked: false, mind }])
  await act(async () => {
    result.current.gesture(point.zone, point.member, false, point.hotspot?.id, undefined, partSignal(point, map, 'tap'))
    await vi.advanceTimersByTimeAsync(0)
  })
  expect(result.current.cue?.message).toBe('耳尖收到一封信。')
  expect(bubble.textContent).toBe('耳尖收到一封信。')
  expect(invoke).toHaveBeenCalledWith('acknowledge_psychology', expect.objectContaining({ decisionId: 'contact', stage: 'playing' }))
  expect(speech.line.mock.calls[0]?.slice(0, 4)).toEqual([owner, undefined, line, undefined])
  close()
})

it.each([
  ['committed', '早安', undefined, 1],
  ['preempted', '早安', '晚安，做个好梦。', 0],
  ['same words from another speaker', '早安', '早安', 0],
  ['empty', '', undefined, 0],
  ['blank', '   ', undefined, 0],
] as const)('checks the visible bubble before acknowledging a part caption (%s)', (_, message, override, count) => {
  const { result, bus } = lines(override)
  act(() => result.current.gesture('head', 0, false, 'red-ear', undefined, { partId: 'ear-left', gesture: 'tap' }))
  const { eventId } = bus.postMessage.mock.lastCall![0]
  const data = { type: 'show', action: 'idle', textOnly: true, member: 0, message,
    partReceipt: eventId, round: 11, confirm: true, expires: 2100 }
  for (let i = 0; i < 2; i++) act(() => bus.onmessage({ data: { ...data } }))
  expect(bus.postMessage.mock.calls.filter(([v]) => v.type === 'painted')).toHaveLength(count)
})

it.each(['wrong pose', 'missing still', 'poster', 'broken strip', 'reduced', 'substitute'] as const)(
  'does not turn a %s into a contact', async source => {
    const { hit, canvas } = await show(source)
    expect(getFrame(canvas)?.fallback).toBeTruthy()
    expect(hit(123, 52)).toMatchObject({ zone: 'head', partId: undefined, hotspot: undefined })
  })

it('does not confirm a generic motion cue with a single picture', async () => {
  const { canvas } = await show('png')
  const { result, bus } = lines()
  act(() => bus.onmessage({ data: { type: 'show', action: 'idle', member: 0, message: '',
    round: 12, confirm: true, expires: 2100 } }))
  expect(result.current.cue?.round).toBe(12)
  result.current.paint(canvas)
  expect(bus.postMessage).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'painted' }))
})

it('confirms only the matching bound single-frame drawing for a pending part', async () => {
  const { result, bus } = lines()
  act(() => result.current.gesture('head', 0, false, 'red-ear', undefined, { partId: 'ear-left', gesture: 'tap' }))
  const { eventId } = bus.postMessage.mock.lastCall![0]
  const action = 'mail:listen'
  act(() => bus.onmessage({ data: { type: 'show', action, member: 0, message: '', packBinding: true,
    partReceipt: eventId, round: 11, confirm: true, expires: 2100 } }))
  const paint = { type: 'painted', round: 11, action }
  for (const candidate of [await show('cell'), await show('substitute', action)]) {
    result.current.paint(candidate.canvas)
    expect(bus.postMessage).not.toHaveBeenCalledWith(paint)
  }
  const actual = await show('cell', action)
  result.current.paint(actual.canvas)
  expect(bus.postMessage).toHaveBeenLastCalledWith(paint)
})

async function summon(override?: string, eligible = true) {
  const { result, bus, env } = lines(override)
  const channel = { close: vi.fn(), postMessage: (data: unknown) => bus.onmessage({ data }) } as unknown as BroadcastChannel
  bus.postMessage.mockImplementation(data => channel.onmessage?.({ data } as MessageEvent))
  const host = scheduler({ ...env, channel: () => channel }, vi.fn())
  const close = host.connect()
  const speech = { phase: 'idle' as const, line: vi.fn(), stopLine: vi.fn() }
  const line = { id: 'hello', scene: 'summon', text: '早安', voice: 'audio', audio: 'welcome.wav',
    weight: 1, priority: 1, cooldown: 0 } as const
  const single = { member: 0, action: 'happy', line, libraryId: 'book', stillCaption: eligible }
  const receipt = vi.fn(async (_stage: string) => true)
  const mind = { revision: 3, catalogRevision: 1, idleMs: 0, plan: async () => ({ ticket: { single }, receipt }) }
  const api = { readAudio: vi.fn() }
  const configure = (muted: boolean) => host.configure({ speech, api, voiceRevision: 0, muted, busy: false },
    [{ pet: owner, open: true, blocked: false, mind, libraryId: 'book' }])
  await act(async () => {
    configure(false)
    await vi.advanceTimersByTimeAsync(0)
  })
  expect(result.current.cue?.message).toBe('早安')
  expect(receipt).not.toHaveBeenCalled()
  return { result, receipt, speech, configure, close, bus }
}

it.each([
  ['original', undefined, 'png', 1],
  ['replaced', '另一条消息', 'png', 0],
  ['same words from another speaker', '早安', 'png', 0],
  ['poster', undefined, 'poster', 0],
  ['failed image', undefined, 'missing still', 0],
  ['substituted idle', undefined, 'substitute', 0],
] as const)('acknowledges a summon recording only with its own caption and exact still (%s)', async (_, override, source, count) => {
  const { canvas } = await show(source, 'happy')
  const { result, receipt, speech, close } = await summon(override)
  await act(async () => {
    result.current.paint(canvas)
    result.current.paint(canvas)
    await vi.advanceTimersByTimeAsync(0)
  })
  expect(receipt.mock.calls).toEqual(count ? [['playing']] : [])
  expect(speech.line).toHaveBeenCalledTimes(count)
  if (count) expect(speech.line.mock.lastCall?.[6]).toBe('recording-only')
  close()
})

it('rejects a window claim without a native caption plan and still allows a real animation receipt', async () => {
  const { result, receipt, speech, close, bus } = await summon(undefined, false)
  const painted = { type: 'painted', round: result.current.cue?.round, action: 'happy' }
  bus.postMessage({ ...painted, stillCaption: true })
  expect(receipt).not.toHaveBeenCalled()
  await act(async () => { bus.postMessage(painted) })
  expect(receipt.mock.calls).toEqual([['playing']])
  expect(speech.line).toHaveBeenCalledOnce()
  expect(speech.line.mock.lastCall?.[6]).toBeUndefined()
  close()
})

it('keeps the original voice policy when the same summon actually draws an animation', async () => {
  const { canvas } = await show('animation', 'happy')
  expect(getFrame(canvas)).toBeDefined()
  expect(getFrame(canvas)?.fallback).toBeUndefined()
  const { result, receipt, speech, close } = await summon()
  await act(async () => result.current.paint(canvas))
  expect(receipt.mock.calls).toEqual([['playing']])
  expect(speech.line).toHaveBeenCalledOnce()
  expect(speech.line.mock.lastCall?.[6]).toBeUndefined()
  close()
})

it('respects a rejected native receipt and never retries the still on repaint', async () => {
  const { canvas } = await show('png', 'happy')
  const { result, receipt, speech, close } = await summon()
  receipt.mockResolvedValueOnce(false)
  const paint = result.current.paint
  await act(async () => paint(canvas))
  await act(async () => paint(canvas))
  expect(receipt.mock.calls.filter(([stage]) => stage === 'playing')).toHaveLength(1)
  expect(speech.line).not.toHaveBeenCalled()
  close()
})

it('does not start a delayed recording after muting and unmuting the same original', async () => {
  const { canvas } = await show('png', 'happy')
  const { result, receipt, speech, configure, close } = await summon()
  let approve!: (ok: boolean) => void
  receipt.mockImplementationOnce(() => new Promise<boolean>(resolve => { approve = resolve }))
  act(() => result.current.paint(canvas))
  expect(receipt.mock.calls).toEqual([['playing']])
  await act(async () => {
    configure(true)
    configure(false)
    approve(true)
    await vi.advanceTimersByTimeAsync(0)
  })
  expect(speech.line).not.toHaveBeenCalled()
  close()
})

it('rechecks the visible caption round across replacement, expiry, hiding and reuse', async () => {
  const { canvas } = await show('png', 'happy')
  const idle = await show('png')
  const { result, bus, env } = lines()
  let now = 100
  env.now = () => now
  function next(round: number, stillCaption = true) {
    act(() => bus.onmessage({ data: { type: 'show', action: 'happy', member: 0, message: '早安',
      stillCaption, round, confirm: true, expires: now + 1000 } }))
    return result.current.paint
  }
  const obsolete = next(1)
  const explicit = next(2, false)
  obsolete(canvas)
  explicit(canvas)
  const expired = next(3)
  now += 1001
  expired(canvas)
  const hidden = next(4)
  env.visible = () => false
  hidden(canvas)
  env.visible = () => true
  next(5)(idle.canvas)
  next(6)(canvas)
  next(7, false)(canvas)
  next(8)(canvas)
  const receipts = bus.postMessage.mock.calls.map(([msg]) => msg).filter(msg => msg.type === 'painted')
  expect(receipts).toEqual([6, 8].map(round => ({ type: 'painted', round, action: 'happy', stillCaption: true })))
})
