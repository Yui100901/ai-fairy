// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { setFrame } from '../appearance/frame'
import type { Hotspot, LiftInput } from '../appearance/pack'
import { pets } from '../preview/model'
import { defaults, type Visual } from '../profiles/model'
import type { MemberHit } from './gesture'
import { FloatingPet } from './FloatingPet'

const { pick, head, detail, gesture, blocked } = vi.hoisted(() => ({
  pick: vi.fn<() => MemberHit | null>(), head: vi.fn(), detail: vi.fn(), gesture: vi.fn(), blocked: vi.fn(),
}))
let visual: Visual
let gravity = false
let line: import('../studio/scenes').WindowCue | undefined
let life: { quota?: 'fixed' | 'seat'; quotaSide?: 'left' | 'right'; goodnight?: number; goodnightSide?: 'left' | 'right' }
const report = vi.hoisted(()=>vi.fn())
vi.mock('../psychology/bridge',()=>({stimulate:report}))
vi.mock('../psychology/useMind',()=>({useWindowMind:()=>({status:'ready',mind:{revision:1}}),useActivity:vi.fn()}))
vi.mock('../profiles/useProfiles', () => ({ useVisual: () => ({ value: visual }) }))
vi.mock('./gesture', async original => ({ ...await original<typeof import('./gesture')>(), memberHit: pick }))
vi.mock('./lines', () => ({ useWindowLines: (_visual: Visual, _enabled: boolean, paused: boolean) => {
  blocked(paused)
  return { detail, gesture, cue: line }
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
    openChat: vi.fn(async () => {}), grip: vi.fn(async () => {}), interaction: vi.fn(async () => {}),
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
