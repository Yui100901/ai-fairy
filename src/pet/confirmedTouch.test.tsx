// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { setFrame } from '../appearance/frame'
import type { Hotspot, LiftInput } from '../appearance/pack'
import type { PartGesture } from '../appearance/partBindings'
import { pets } from '../preview/model'
import { defaults, type Visual } from '../profiles/model'
import { pageEnvironment } from '../runtime/environment'
import type { NativeScene } from '../runtime/nativeScene'
import { scheduler } from '../runtime/presenter'
import type { MemberHit } from './gesture'
import { FloatingPet } from './FloatingPet'

const { pick, head, detail, gesture, blocked } = vi.hoisted(() => ({
  pick: vi.fn<typeof import('./gesture').memberHit>(), head: vi.fn(), detail: vi.fn(), gesture: vi.fn(), blocked: vi.fn(),
}))
let visual: Visual
type Lines = typeof import('./lines').useWindowLines
let liveLines: Lines | undefined
let gravity = false
let line: import('../studio/scenes').WindowCue | undefined
let life: { quota?: 'fixed' | 'seat'; quotaSide?: 'left' | 'right'; goodnight?: number; goodnightSide?: 'left' | 'right' }
const report = vi.hoisted(()=>vi.fn())
vi.mock('../psychology/bridge',()=>({stimulate:report}))
vi.mock('../psychology/useMind',()=>({useWindowMind:()=>({status:'ready',mind:{revision:1}}),useActivity:vi.fn()}))
vi.mock('../profiles/useProfiles', () => ({ useVisual: () => ({ value: visual }) }))
vi.mock('./gesture', async original => ({ ...await original<typeof import('./gesture')>(), memberHit: pick }))
vi.mock('./lines', () => ({ useWindowLines: (...args: Parameters<Lines>) => {
  blocked(args[2])
  return liveLines?.(...args) ?? { detail, gesture, cue: line }
} }))
vi.mock('../social/useLife', () => ({
  useMyLife: () => undefined,
  useLife: () => ({
    ...life, gravity, prefs: { touchMood: true, liftMotion: true, temperament: 'calm' }, head,
    placement: vi.fn(), control: vi.fn(async () => {}), attention: { attention: { caress: true } },
  }),
}))
vi.mock('../appearance/Fairy', () => ({
  Fairy: ({ action, lift, localPose }: { action: string; lift?: LiftInput; localPose?: string }) =>
    <canvas data-action={action} data-pose={localPose} data-phase={lift?.phase} data-grip={lift?.pressed?.id} data-round={lift?.round} />,
}))

const ear: Hotspot = {
  id: 'ear', action: 'core:idle', base: 'head', shape: 'ellipse', priority: 10, accepts: ['touch', 'grip'],
  x: .1, y: .1, width: .2, height: .2,
}
function point(hotspot?: Hotspot, zone: MemberHit['zone'] = 'body', member = 0): MemberHit {
  return { petId: visual.id, revision: visual.revision, member, grip: { x: .2, y: .2 }, zone: hotspot?.base ?? zone, hotspot }
}
beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('BroadcastChannel', undefined)
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  gravity = false
  liveLines = undefined
  line = undefined
  life = {}
  // Frozen native responses. Exact thresholds and distributions are
  // exercised by psychology::touch, independent of this pointer fixture.
  const replies = [
    [1,undefined,false],[2,undefined,false],[3,'curious',true],[4,'curious',false],
    [5,'curious',false],[6,'weary',true],[7,'weary',false],[7,'weary',false],[0,'soothed',true],
  ]
  report.mockImplementation(async (_pet,kind)=>{
    const [count,mood,announce]=kind.startsWith('touch.') ? replies.shift()! : []
    return {revision:1,single:count===undefined ? {} : {touch:{count,mood,announce,round:1,quick:1,remainingMs:20000}}}
  })
  visual = { ...defaults().pets[0]!, packId: 'synthetic' }
  pick.mockReturnValue(point(ear))
})
afterEach(() => {
  cleanup()
  localStorage.clear()
  vi.restoreAllMocks()
  vi.clearAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
const mouse = { pointerType: 'mouse', pointerId: 7, button: 0, isPrimary: true, clientX: 32, clientY: 32, screenX: 120 }
function surface(member = 0, toss?: import('../desktop').Desktop['toss']) {
  const host = {
    releaseGrip: async () => ({ schema: 1 as const, requestId: 1, revision: visual.revision, fast: !!toss }),
    toss, list: vi.fn(), watch: vi.fn(), show: vi.fn(), drag: vi.fn(async () => {}),
    openChat: vi.fn(async () => {}), grip: vi.fn(async () => null), interaction: vi.fn(async () => {}),
  }
  const view = render(<FloatingPet pet={pets[0]} host={host} />)
  const button = view.container.querySelector<HTMLButtonElement>('[data-member="' + member + '"]')!
  const canvas = button.querySelector('canvas')!
  Object.assign(button, { hasPointerCapture: () => true })
  function pointer(type: string, clientX = mouse.clientX) {
    const event = new PointerEvent(type, { ...mouse, clientX, bubbles: true, buttons: type === 'pointerup' ? 0 : 1 })
    Object.defineProperty(event, 'timeStamp', { value: performance.now() })
    fireEvent(button, event)
  }
  const down = () => pointer('pointerdown')
  const up = () => pointer('pointerup')
  const click = (detail = 1) => fireEvent.click(button, { ...mouse, detail })
  function tap(detail = 1) { down(); up(); click(detail) }
  const refresh = () => view.rerender(<FloatingPet pet={pets[0]} host={host} />)
  return { button, canvas, host, down, up, click, tap, pointer, refresh }
}

function configure(...gestures: PartGesture[]) {
  visual.interactionMap = { zones: { ear: 'ear-left' }, gestures: { 'ear-left': gestures } }
  const candidate = { ...point(ear), partId: 'ear-left' }
  pick.mockReturnValue(candidate)
  return candidate
}
const signals = () => gesture.mock.calls.map(args => args[5]?.gesture).filter(Boolean)

it.each(['flat', 'spatial'])('checks the painted %s region on press, release and click', async mode => {
  pick.mockImplementation((await vi.importActual<typeof import('./gesture')>('./gesture')).memberHit)
  const zone = { id: 'rim', target: 'joint:3', partId: 'ear-left', base: 'head' as const,
    priority: 3, accepts: ['touch' as const] }
  visual.interactionMap = { zones: { ear: 'ear-left' }, spatial: [zone], gestures: { 'ear-left': ['tap'] } }
  const { canvas, down, up, click, tap } = surface()
  canvas.style.transform = 'scaleX(-1)'
  canvas.getBoundingClientRect = () => new DOMRect(0, 0, 160, 160)
  let visible = true
  setFrame(canvas, {
    aspect: 1, rect: { x: 0, y: 0, width: 1, height: 1 }, regions: [], copyTo() {},
    alphaAt: (u, v) => u > .7 && v < .3 ? 255 : 0,
    hotspotAt: () => visible ? ear : undefined,
    spatial: mode === 'spatial' ? { pick: () => visible ?
      { target: zone.target, root: [0, 0, 0], local: [0, 0, 0], via: 'skin', zone } : undefined } : undefined,
  })
  down()
  visible = false
  up()
  click()
  visible = true
  down()
  up()
  visible = false
  click()
  expect(gesture).not.toHaveBeenCalled()
  visible = true
  tap()
  expect(gesture.mock.calls).toEqual([['head', 0, false, mode === 'spatial' ? 'rim' : 'ear', undefined,
    { partId: 'ear-left', gesture: 'tap' }]])
})

it('wakes instead of dispatching a configured tap or long hold', async () => {
  configure('tap', 'hold')
  const { button, tap, down, up, click } = surface()
  fireEvent.contextMenu(button)
  fireEvent.click(screen.getByText('打个盹'))
  gesture.mockClear()
  tap()
  expect(button.dataset.sleepStage).toBe('sleep-call')
  down()
  await advance(560)
  up()
  click()
  expect(signals()).toEqual([])
})

it('does not borrow a body double click from a different part', async () => {
  visual.interactionMap = { gestures: { body: ['tap'], tail: ['tap'] } }
  pick.mockReturnValue({ ...point(), partId: 'body' })
  const { tap, button, host } = surface()
  tap()
  pick.mockReturnValue({ ...point(), partId: 'tail' })
  tap(2)
  fireEvent.doubleClick(button, { ...mouse, detail: 2 })
  await advance(550)
  expect(host.openChat).not.toHaveBeenCalled()
  expect(signals()).toEqual([])
})

it.each([
  [1, 'tap'], [2, 'double'], [3, 'repeat'],
] as const)('resolves %i verified taps once, without a preliminary poke or mood', async (count, expected) => {
  configure('tap', 'double', 'repeat')
  const { tap, button, host } = surface()
  for (let i = 1; i <= count; i++) {
    tap(i)
    if (i === 2) fireEvent.doubleClick(button, { ...mouse, detail: 2 })
    await advance(110)
  }
  if (count < 3) expect(gesture).not.toHaveBeenCalled()
  await advance(600)
  expect(gesture.mock.calls).toEqual([['head', 0, false, 'ear', undefined, { partId: 'ear-left', gesture: expected }]])
  expect(report).not.toHaveBeenCalled()
  expect(host.openChat).not.toHaveBeenCalled()
})

it('uses legacy confirmed tap once on a part with only a double binding', async () => {
  configure('double')
  const { tap } = surface()
  tap()
  await advance(510)
  expect(gesture.mock.calls).toEqual([['head', 0, false, 'ear']])
  expect(report).toHaveBeenCalledOnce()
  expect(report.mock.calls[0]![1]).toBe('touch.poke.confirmed')
})

it.each(['revision', 'member', 'part', 'zone', 'pose', 'occluded', 'blur', 'cancel', 'escape', 'menu'])(
  'retires a pending part response on %s', async reason => {
    const candidate = configure('double', 'tap')
    const { tap, refresh, button, down } = surface()
    tap()
    if (reason === 'revision') { visual = { ...visual, revision: visual.revision + 1 }; refresh() }
    if (reason === 'member') pick.mockReturnValue({ ...candidate, member: 1 })
    if (reason === 'part') pick.mockReturnValue({ ...candidate, partId: 'ear-right' })
    if (reason === 'zone') pick.mockReturnValue({ ...candidate, hotspot: { ...ear, id: 'ear-2' } })
    if (reason === 'pose') pick.mockReturnValue({ ...candidate, pose: 'core:playing' })
    if (reason === 'occluded') pick.mockReturnValue(null)
    if (reason === 'blur') fireEvent.blur(window)
    if (reason === 'cancel') { down(); fireEvent.pointerCancel(button, mouse) }
    if (reason === 'escape') fireEvent.keyDown(window, { key: 'Escape' })
    if (reason === 'menu') fireEvent.contextMenu(button)
    await advance(510)
    expect(signals()).toEqual([])
    expect(report).not.toHaveBeenCalled()
  },
)

it('confirms long holds on release and invalidates even a brief excursion through a transparent pixel', async () => {
  configure('hold', 'tap', 'double')
  const { tap, down, up, click, pointer } = surface()
  tap()
  down()
  await advance(650)
  expect(gesture).not.toHaveBeenCalled()
  up()
  click(2)
  down()
  pick.mockReturnValueOnce(null)
  pointer('pointermove', 34)
  await advance(650)
  up()
  click()
  await advance(600)
  expect(signals()).toEqual(['hold'])
  expect(report).not.toHaveBeenCalled()
})

it.each(['released', 'cancelled', 'rejected'])('sends grip and release only for native confirmations (%s)', async status => {
  configure('grip', 'release', 'hold', 'tap', 'double')
  const { host, button, down, up, click, pointer, tap } = surface()
  if (status === 'rejected') host.grip.mockRejectedValueOnce(new Error('denied'))
  tap()
  down()
  pointer('pointermove', 38)
  await advance(30)
  pointer('pointermove', 45)
  await advance(20)
  if (status === 'cancelled') fireEvent.pointerCancel(button, mouse)
  up()
  click()
  await advance(650)
  expect(signals()).toEqual(status === 'released' ? ['grip', 'release'] : status === 'cancelled' ? ['grip'] : [])
})

it.each(['following', 'early', 'denied'])('requires the native grant even on a short, stationary release (%s)', async mode => {
  configure('grip', 'release', 'tap')
  const { host, down, pointer, click } = surface()
  let lock!: () => void
  if (mode === 'early') host.interaction.mockImplementationOnce(() => new Promise<void>(resolve => { lock = resolve }))
  const confirmDrag = vi.fn(async () => true)
  const releaseGrip = vi.fn(async () => mode === 'denied' ? undefined :
    { schema: 1 as const, requestId: 1, revision: visual.revision, fast: false })
  Object.assign(host, { confirmDrag, releaseGrip })
  down()
  await advance(12)
  pointer('pointermove', 72)
  await advance(7)
  pointer('pointerup', mode === 'early' ? 72 : 32)
  click()
  if (mode === 'early') lock()
  await advance(650)
  expect(host.grip).toHaveBeenCalledTimes(mode === 'early' ? 0 : 1)
  expect(confirmDrag).toHaveBeenCalledOnce()
  expect(releaseGrip).toHaveBeenCalledExactlyOnceWith([0, 0], visual.revision)
  expect(signals()).toEqual(mode === 'denied' ? ['grip'] : ['grip', 'release'])
})

it.each([
  ['land', 0, 'head', 50], ['land', 1, 'head', 50], ['idle', 0, 'head', 50], ['idle', 1, 'head', 50],
  ['land', 0, 'body', 800], ['land', 1, 'body', 800], ['idle', 0, 'body', 800], ['idle', 1, 'body', 800],
] as const)(
  'paints the confirmed release once before %s can preempt it (%ims delay, %s, held %ims)', async (next, lag, zone, held) => {
    const hit = configure('grip', 'release')
    if (zone === 'body') pick.mockReturnValue({ ...hit, zone, hotspot: { ...ear, base: zone } })
    gravity = next === 'idle'
    liveLines = (await vi.importActual<typeof import('./lines')>('./lines')).useWindowLines
    const pet = { ...defaults().pets[0]!, ...visual }
    const receipt = vi.fn(async (_stage: string) => true)
    const part = { ruleId: 'drop', partId: 'ear-left', gesture: 'release' as const, inline: true }
    const line = { id: 'drop', scene: 'head' as const, text: '耳朵松开啦。', weight: 1, priority: 0, cooldown: 0, voice: 'tts' as const }
    const plan = vi.fn<NativeScene['plan']>(async (_event, facts) => {
      if (facts.gesture === 'release') return { ticket: { single: { part, line, textOnly: true, action: 'idle', member: 0 } }, receipt }
    })
    const windowBus = { close: vi.fn() } as unknown as BroadcastChannel
    const houseBus = { close: vi.fn() } as unknown as BroadcastChannel
    const publish = vi.fn(data => windowBus.onmessage?.({ data } as MessageEvent))
    houseBus.postMessage = publish
    // Preserve FIFO. A slow return trip lets the house answer before it receives
    // the next physical event, isolating the window's own receipt handling.
    let released = false
    windowBus.postMessage = data => {
      const send = () => houseBus.onmessage?.({ data } as MessageEvent)
      if (released && lag) window.setTimeout(send, lag)
      else send()
      if (data.gesture === 'release') released = true
    }
    vi.spyOn(pageEnvironment, 'channel').mockReturnValue(windowBus)
    const host = scheduler({ ...pageEnvironment, channel: () => houseBus }, vi.fn())
    const close = host.connect()
    const speech = { phase: 'idle' as const, line: vi.fn(), stopLine: vi.fn() }
    host.configure({ speech, voiceRevision: 0, busy: false, muted: false }, [
      { pet, open: true, blocked: false, mind: { revision: 1, catalogRevision: 1, idleMs: 0, plan } },
    ])
    const { down, up, pointer } = surface(0, gravity ? async (_velocity, _revision, started) => {
      started({ ms: 200, spin: 0, hard: false, glide: false, impacts: [] })
      return new Promise(resolve => window.setTimeout(() => resolve({ status: 'landed' }), 200))
    } : undefined)
    down()
    pointer('pointermove', 40)
    await advance(held)
    pick.mockReturnValue({ ...point(), partId:'tail' })
    up()
    await advance(0)
    const requests = plan.mock.calls.filter(([, facts]) => facts.gesture === 'release')
    expect(requests).toHaveLength(1)
    expect(requests[0]![1]).toMatchObject({stage:zone,hotspot:'ear',partId:'ear-left'})
    const id = requests[0]![0].eventId
    const shown = publish.mock.calls.some(([v]) => v.type === 'show' && v.partReceipt === id && v.interactionId === id)
    const caption = screen.getByRole('status').textContent
    await advance(lag)
    const result = { shown, caption, receipts: [...receipt.mock.calls], voices: speech.line.mock.calls.length }
    await advance(250)
    expect(plan.mock.calls.filter(([event]) => event.name === 'pet.land')).toHaveLength(1)
    expect(speech.line).toHaveBeenCalledOnce()
    close()
    expect(result).toEqual({ shown: true, caption: line.text, receipts: [['playing']], voices: 1 })
  })

it('distinguishes fast tickles from slow strokes on the same member and ignores cross-part movement', async () => {
  const candidate = configure('stroke', 'tickle')
  const { button } = surface()
  const move = (clientX: number) => fireEvent.pointerMove(button, { ...mouse, clientX, buttons: 0 })
  move(40)
  pick.mockReturnValueOnce({ ...candidate, partId: 'ear-right' })
  move(60)
  move(40)
  expect(gesture).not.toHaveBeenCalled()
  move(60)
  await advance(360)
  move(40)
  expect(signals()).toEqual(['stroke'])
  await advance(1650)
  for (const x of [40, 60, 40]) move(x)
  expect(signals()).toEqual(['stroke', 'tickle'])
  expect(report).not.toHaveBeenCalled()
})

it('sends a mapped spatial tap to the hit copy, without using the original member or the region name as its part', () => {
  visual.group = { mode: 'free', copies: [1] }
  const spatial = { id: 'bone-3', target: 'joint:3', priority: 2, partId: 'tail', base: 'body' as const,
    accepts: ['touch' as const] }
  visual.interactionMap = { spatial: [spatial], gestures: { tail: ['tap', 'double'] } }
  pick.mockReturnValue({ ...point(undefined, 'body', 1), spatial, partId: 'tail' })
  const { tap, button, host } = surface(1)
  tap()
  tap(2)
  fireEvent.doubleClick(button, { ...mouse, detail: 2 })
  expect(gesture.mock.calls).toEqual([['body', 1, false, 'bone-3', undefined, { partId: 'tail', gesture: 'double' }]])
  expect(host.openChat).not.toHaveBeenCalled()
})

it('reserves a grip-only belly hotspot for release while a plain double click still opens chat', async () => {
  visual.interactionMap = { zones: { belly: 'body' }, gestures: { body: ['release'] } }
  pick.mockReturnValue({ ...point({ ...ear, id: 'belly', base: 'body', accepts: ['grip'] }), partId: 'body' })
  const { tap, button, host, down, up, click, pointer } = surface()
  tap()
  await advance(650)
  tap()
  tap(2)
  fireEvent.doubleClick(button, { ...mouse, detail: 2 })
  await advance(650)
  expect(host.openChat).toHaveBeenCalledOnce()
  expect(signals()).toEqual([])
  expect(gesture.mock.calls.some(args => args[3] === 'belly')).toBe(false)
  down()
  pointer('pointermove', 41)
  await advance(50)
  up()
  click()
  await advance(650)
  expect(signals()).toEqual(['release'])
  expect(gesture.mock.calls.filter(args => args[3] === 'belly')).toEqual([
    ['body', 0, false, 'belly', undefined, { partId: 'body', gesture: 'release' }],
  ])
})

it.each([false, true])('preserves ordinary body chat without a double binding (repeat enabled %s)', async repeat => {
  visual.interactionMap = { gestures: { body: repeat ? ['tap', 'repeat'] : ['tap'] } }
  pick.mockReturnValue({ ...point(), partId: 'body' })
  const { tap, button, host } = surface()
  tap()
  tap(2)
  fireEvent.doubleClick(button, { ...mouse, detail: 2 })
  await advance(550)
  expect(host.openChat).toHaveBeenCalledOnce()
  expect(signals()).toEqual([])
})

it('keeps a local drawing within its confirmed touch and yields at a mood threshold', async () => {
  const { canvas, tap, down, up, click } = surface()
  down()
  expect(canvas.dataset.pose).toBeUndefined()
  up()
  click()
  expect(canvas.dataset).toMatchObject({ action: 'touched', pose: 'touch:ear' })
  await advance(1801)
  expect(canvas.dataset.pose).toBeUndefined()
  pick.mockReturnValue(point({ ...ear, id: 'tail', base: 'body' }))
  tap()
  expect(canvas.dataset).toMatchObject({ action: 'idle', pose: 'touch:tail' })
  tap()
  await advance(0)
  expect(canvas.dataset.action).toBe('interaction:curious')
  expect(canvas.dataset.pose).toBeUndefined()
  await advance(1201)
  expect(canvas.dataset.action).toBe('idle')
  expect(canvas.dataset.pose).toBeUndefined()
})

it('attaches the summon round only while that caption owns the visible bubble', () => {
  line = { action: 'happy', member: 0, message: '晚安，做个好梦。', confirm: true, round: 2,
    stillCaption: true, expires: Date.now() + 3500 }
  const { refresh } = surface()
  const displayed = () => screen.getByRole('status').querySelector('span')?.dataset.lineRound
  expect(displayed()).toBe('2')
  life.goodnight = Date.now()
  refresh()
  expect(screen.getByRole('status').textContent).toBe(line.message)
  expect(displayed()).toBeUndefined()
  life.goodnight = undefined
  line = { ...line, round: 3 }
  refresh()
  expect(displayed()).toBe('3')
})

it('leaves a local drawing under a native caption and yields to an actual selected action', async () => {
  const { canvas, tap, refresh } = surface()
  tap()
  await advance(0)
  line = { action: 'idle', member: 0, textOnly: true, message: '耳朵', expires: Date.now() + 3500 }
  refresh()
  expect(canvas.dataset.pose).toBe('touch:ear')
  line = { ...line, action: 'talking', textOnly: false, confirm: true, round: 2 }
  refresh()
  expect(canvas.dataset.action).toBe('talking')
  expect(canvas.dataset.pose).toBeUndefined()
  line = { ...line, sourceId: 'builtin', action: 'core:happy', round: 3 }
  refresh()
  expect(canvas.dataset.action).toBe('core:happy')
  expect(canvas.dataset.pose).toBeUndefined()
})

it('keeps captions open for a confirmed body hotspot but locks them on a plain body click', async () => {
  const { tap } = surface()
  pick.mockReturnValue(point({ ...ear, id: 'star', base: 'body' }))
  tap()
  expect(blocked).toHaveBeenLastCalledWith(false)
  await advance(0)
  expect(gesture).toHaveBeenCalledTimes(1)
  pick.mockReturnValue(point())
  tap()
  expect(blocked).toHaveBeenLastCalledWith(true)
})

it('limits a directional nod to the active reply and preserves the generic goodnight slot', () => {
  life = { goodnight: 1234, goodnightSide: 'left' }
  const { canvas, refresh } = surface()
  expect(canvas.dataset).toMatchObject({ action: 'interaction:goodnight', pose: 'goodnight-left' })
  life = { goodnight: 2234 }
  refresh()
  expect(canvas.dataset.action).toBe('interaction:goodnight')
  expect(canvas.dataset.pose).toBeUndefined()
  life = {}
  refresh()
  expect(canvas.dataset.action).toBe('idle')
})

it('latches the tap side and releases the seat drawing when the strip goes away', async () => {
  life = { quota: 'seat', quotaSide: 'left' }
  const { canvas, refresh, button } = surface()
  fireEvent.contextMenu(button)
  fireEvent.click(screen.getByText('敲敲额度条'))
  expect(canvas.dataset.pose).toBe('bar-tap-left')
  life = { quota: 'fixed', quotaSide: 'right' }
  refresh()
  expect(canvas.dataset.pose).toBe('bar-tap-left')
  await advance(651)
  expect(canvas.dataset.pose).toBeUndefined()
  life = { quota: 'seat' }
  refresh()
  expect(canvas.dataset).toMatchObject({ action: 'interaction:ledge-sit', pose: 'bar-seat' })
  life = {}
  refresh()
  expect(canvas.dataset.pose).toBe('bar-leave')
  await advance(501)
  expect(canvas.dataset.pose).toBeUndefined()
})

it.each(['changed zone', 'changed pose', 'new revision', 'new member', 'transparent', 'late click',
  'capture lost', 'cancel', 'blur', 'menu', 'long hold'])('retires an unconfirmed hotspot after %s', async reason => {
  const { button, host, down, up, click, tap } = surface()
  down()
  if (reason === 'changed zone') pick.mockReturnValue(point({ ...ear, id: 'tail' }))
  if (reason === 'changed pose') pick.mockReturnValue(point({ ...ear, action: 'core:happy' }))
  if (reason === 'new revision') pick.mockReturnValue({ ...point(ear), revision: visual.revision + 1 })
  if (reason === 'new member') pick.mockReturnValue(point(ear, 'head', 1))
  if (reason === 'transparent') pick.mockReturnValue(null)
  if (reason === 'capture lost') fireEvent.lostPointerCapture(button, mouse)
  if (reason === 'cancel') fireEvent.pointerCancel(button, mouse)
  if (reason === 'blur') fireEvent.blur(window)
  if (reason === 'menu') {
    fireEvent.contextMenu(button)
    expect(button.disabled).toBe(true)
    fireEvent.keyDown(window, { key: 'Escape' })
  }
  if (reason === 'long hold') await advance(501)
  up()
  if (reason === 'late click') pick.mockReturnValue(point(undefined, 'head'))
  click()
  await advance(600)
  expect(gesture).not.toHaveBeenCalled()
  expect(head).not.toHaveBeenCalled()
  expect(host.openChat).not.toHaveBeenCalled()
  pick.mockReturnValue(point(ear))
  tap()
  tap()
  await advance(0)
  expect(detail).not.toHaveBeenCalled()
  expect(gesture.mock.calls.map(call => call[3])).toEqual(['ear', 'ear'])
})

it('crossing the drag threshold keeps the pressed grip and never counts the release as a tap', async () => {
  const { canvas, host, down, up, click, pointer } = surface()
  down()
  expect(canvas.dataset.phase).toBeUndefined()
  pointer('pointermove', 37)
  expect(host.grip).not.toHaveBeenCalled()
  pointer('pointermove', 38)
  await advance(10)
  expect(host.grip).toHaveBeenCalledWith([32, 32], visual.revision)
  expect(canvas.dataset).toMatchObject({ grip: 'ear', phase: 'lift' })
  const round = canvas.dataset.round
  await advance(3100)
  expect(canvas.dataset).toMatchObject({ phase: 'long', round })
  up()
  click()
  // The native lock resolves before React installs the landing timer.
  await advance(0)
  expect(canvas.dataset).toMatchObject({ phase: 'release', round })
  await advance(1200)
  expect(canvas.dataset.phase).toBeUndefined()
  expect(report.mock.calls.map(([,kind])=>kind)).toEqual(['lift.start','lift.held','lift.release.gentle'])
  expect(gesture).toHaveBeenCalledWith('land',0,false,undefined,report.mock.calls[0]![2])
  expect(gesture.mock.calls.some(([kind]) => kind === 'body' || kind === 'head')).toBe(false)
  expect(detail).not.toHaveBeenCalled()
  expect(head).not.toHaveBeenCalled()
})

it('preserves body double-click chat without contributing a poke to the next round', async () => {
  pick.mockReturnValue(point())
  const { host, button, tap } = surface()
  tap()
  await advance(250)
  tap(2)
  fireEvent.doubleClick(button, { ...mouse, detail: 2 })
  await advance(2400)
  expect(host.openChat).toHaveBeenCalledOnce()
  expect(gesture.mock.calls.filter(([kind]) => kind === 'body')).toHaveLength(0)
  pick.mockReturnValue(point(ear))
  tap()
  tap()
  await advance(0)
  expect(detail).not.toHaveBeenCalled()
  tap()
  await advance(0)
  expect(report.mock.calls.map(([,kind])=>kind)).toEqual(Array(3).fill('touch.poke.confirmed'))
  expect(detail).toHaveBeenCalledWith('curious', 1, 'ear')
})

it('does not replace the original’s touch memory with copy gestures', async () => {
  visual.group = { mode: 'free', copies: [1] }
  const { tap } = surface(1)
  pick.mockReturnValue(point(undefined, 'body', 1))
  for (let i = 0; i < 3; i++) {
    tap()
    await advance(600)
  }
  expect(gesture.mock.calls.map(([kind, member]) => [kind, member])).toEqual(Array(3).fill(['body', 1]))
  expect(detail).not.toHaveBeenCalled()
})

it('gives waking priority over local reactions and body chat', async () => {
  const { button, tap, host } = surface()
  fireEvent.contextMenu(button)
  fireEvent.click(screen.getByText('打个盹'))
  expect(button.dataset.sleepStage).toBe('sleep-enter')
  gesture.mockClear()
  tap()
  expect(button.dataset.sleepStage).toBe('sleep-call')
  pick.mockReturnValue(point())
  tap(2)
  fireEvent.doubleClick(button, { ...mouse, detail: 2 })
  await advance(150)
  expect(button.dataset.sleepStage).toBe('sleep-call')
  expect(host.openChat).not.toHaveBeenCalled()
  expect(gesture).not.toHaveBeenCalled()
  expect(detail).not.toHaveBeenCalled()
  expect(head).not.toHaveBeenCalled()
})

it('changes mood once per threshold, then accepts one real head stroke and one ordinary comfort click', async () => {
  const { button, canvas, tap } = surface()
  for (let i = 0; i < 7; i++) tap()
  await advance(0)
  expect(detail.mock.calls).toEqual([['curious', 1, 'ear'], ['weary', 1, 'ear']])
  expect(head).not.toHaveBeenCalled()
  expect(canvas.dataset.action).toBe('interaction:weary')
  await advance(2000)
  vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 160, 160))
  setFrame(canvas, {
    rect: { x: 0, y: 0, width: 1, height: 1 }, aspect: 1, regions: [],
    alphaAt: () => 255, copyTo: vi.fn(),
  })
  for (const x of [40, 60, 40]) fireEvent.pointerMove(button, { ...mouse, clientX: x, buttons: 0 })
  expect(head).toHaveBeenCalledOnce()
  expect(detail).toHaveBeenCalledTimes(2)
  pick.mockReturnValue(point(undefined, 'head'))
  tap()
  await advance(0)
  expect(head).toHaveBeenCalledTimes(2)
  expect(report.mock.calls.slice(-2).map(([,kind])=>kind)).toEqual(Array(2).fill('touch.soothe.confirmed'))
  expect(detail.mock.calls.at(-1)).toEqual(['soothed', 1, undefined])
  await advance(2000)
  expect(canvas.dataset.action).toBe('idle')
  expect(detail).toHaveBeenCalledTimes(3)
})

it.each([true, false])('keeps the carried expression until the final native receipt then shows the landing cut (hard %s)', async hard => {
  gravity = true
  const { down, up, canvas, pointer } = surface(0, async (_velocity, _revision, started) => {
    started({ ms: 200, spin: 0, hard, glide: false, impacts: [30, 120] })
    return new Promise(resolve => window.setTimeout(() => resolve({ status: 'landed' }), 200))
  })
  down()
  pointer('pointermove', 40)
  await advance(50)
  up()
  await advance(0)
  expect(canvas.dataset.phase).toBe('release')
  await advance(150)
  expect(canvas.dataset.phase).toBe('release')
  await advance(50)
  expect(canvas.dataset.phase).toBeUndefined()
  expect(canvas.dataset.action).toBe(hard ? 'interaction:land-hard' : 'interaction:land-soft')
  expect(gesture.mock.calls.filter(([name]) => name === (hard ? 'dizzy' : 'land'))).toHaveLength(1)
  expect(gesture).toHaveBeenCalledWith(hard?'dizzy':'land',0,true,undefined,report.mock.calls[0]![2])
})
