// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { setFrame } from '../appearance/frame'
import { hotspotAt, type Hotspot, type Region } from '../appearance/pack'
import { pets } from '../preview/model'
import { defaults, type Visual } from '../profiles/model'
import example from '../studio/interactions/example.fixture.json'
import { FloatingPet } from './FloatingPet'
import { readMask } from './hitMap'
import { applyPeek } from './peekGeometry'

const { head, detail, gesture } = vi.hoisted(() => ({ head: vi.fn(), detail: vi.fn(), gesture: vi.fn() }))
const report = vi.hoisted(() => vi.fn())
vi.mock('../psychology/bridge', () => ({ stimulate: report }))
vi.mock('../psychology/useMind', () => ({
  useWindowMind: () => ({ status: 'ready', mind: { revision: 1 } }), useActivity: vi.fn(),
}))

// Replay the actual Rust round boundaries. The page never computes thresholds
// or infers a new round from the duration of a painted animation.
function replayRounds() {
  const replies = [
    [1, 1, null, false], [1, 2, null, false], [1, 3, 'curious', true],
    [1, 3, 'curious', false], [1, 0, 'soothed', true],
    [2, 1, null, false], [2, 2, null, false], [2, 3, 'curious', true],
  ]
  report.mockImplementation(async (_pet, kind) => {
    if (!kind.startsWith('touch.')) return
    const [round, count, mood, announce] = replies.shift()!
    return { revision: 1, single: { touch: { round, count, mood, announce, remainingMs: count ? 20000 : 800 } } }
  })
}
let visual: Visual
vi.mock('../profiles/useProfiles', () => ({ useVisual: () => ({ value: visual }) }))
vi.mock('./lines', () => ({ useWindowLines: () => ({ detail, gesture }) }))
vi.mock('../social/useLife', () => ({
  useMyLife: () => undefined,
  useLife: () => ({
    prefs: { touchMood: true }, head, placement: vi.fn(), control: vi.fn(async () => {}),
    attention: { attention: { caress: true } },
  }),
}))
vi.mock('../appearance/Fairy', () => ({
  Fairy: ({ action }: { action: string }) => <canvas data-action={action} />,
}))

beforeEach(() => {
  report.mockReset().mockResolvedValue(undefined)
  vi.useFakeTimers()
  vi.stubGlobal('BroadcastChannel', undefined)
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  visual = { ...defaults().pets[0]!, packId: 'legacy' }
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
// The original Star Mail outfit declares only these two regions, without hotspots.
const old: Region[] = [
  { id: 'head', x: .15, y: .13, width: .7, height: .53 },
  { id: 'body', x: .16, y: .66, width: .68, height: .3 },
]
const sleeve: Hotspot = {
  id: 'sleeve', action: 'core:idle', base: 'body', shape: 'rect', priority: 1,
  accepts: ['touch'], x: .2, y: .67, width: .6, height: .24,
}
const prop: Hotspot = {
  ...sleeve, id: 'star', shape: 'ellipse', priority: 5, accepts: ['touch', 'prop'],
  x: .5, width: .24, firstFrame: 1, lastFrame: 2,
}

function setup(regions: Region[] = old) {
  const host = {
    list: vi.fn(), watch: vi.fn(), show: vi.fn(), drag: vi.fn(async () => {}),
    openChat: vi.fn(async () => {}), interaction: vi.fn(async () => {}),
  }
  const view = render(<FloatingPet pet={pets[0]} host={host} />)
  const button = view.container.querySelector<HTMLButtonElement>('[data-member="0"]')!
  const canvas = button.querySelector('canvas')!
  const data = new Uint8ClampedArray(100 * 100 * 4)
  for (let y = 0; y < 100; y++) for (let x = 0; x < 100; x++) {
    const radius = Math.hypot(x - 62, y - 79)
    data[(100 * y + x) * 4 + 3] = radius < 3 ? 0 : radius < 4 ? 23 : 255
  }
  Object.defineProperties(button, { clientWidth: { value: 100 }, clientHeight: { value: 100 } })
  vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 100, 100))
  function paint(zones: Hotspot[] = [], frame = 2, placeholder = false) {
    setFrame(canvas, {
      aspect: 1, regions, rect: { x: 0, y: 0, width: 1, height: 1 }, placeholder,
      hotspotAt: (x, y) => hotspotAt(zones, x, y, 'core:idle', frame),
      alphaAt: (x, y) => data[(Math.floor(y * 100) * 100 + Math.floor(x * 100)) * 4 + 3]!,
      mask: () => ({ width: 100, height: 100, data }), copyTo() {},
    })
  }
  paint()
  function point(clientX: number, clientY = 79, detail = 1) {
    const mouse = { pointerType: 'mouse', pointerId: 8, button: 0, isPrimary: true, clientX, clientY, detail }
    const down = () => fireEvent.pointerDown(button, { ...mouse, buttons: 1 })
    function release() {
      fireEvent.pointerUp(button, mouse)
      fireEvent.click(button, mouse)
      if (detail === 2) fireEvent.doubleClick(button, mouse)
    }
    return { down, release, tap() { down(); release() } }
  }
  return { button, canvas, host, point, paint }
}

it('keeps head-only legacy packs head-only and handles an unmarked spot on an old two-region outfit', async () => {
  const first = setup(example['appearance.json'].regions as Region[])
  first.point(45).tap()
  first.point(45, 45).tap()
  await advance(0)
  expect(head).toHaveBeenCalledOnce()
  expect(gesture.mock.calls.map(([kind]) => kind)).toEqual(['head'])
  cleanup()
  gesture.mockClear()
  report.mockClear()
  replayRounds()
  const { point, host } = setup()
  point(43).tap()
  await advance(170)
  point(43, 79, 2).tap()
  await advance(2500)
  expect(host.openChat).toHaveBeenCalledOnce()
  expect(report).not.toHaveBeenCalled()
  expect(gesture.mock.calls.map(([kind]) => kind)).toEqual(['chat'])
  for (let i = 0; i < 3; i++) {
    point(43).tap()
    await advance(650)
  }
  expect(detail.mock.calls).toEqual([['curious', 1, undefined]])
  point(42, 40).tap()
  point(42, 40).tap()
  await advance(0)
  expect(detail.mock.calls.at(-1)).toEqual(['soothed', 1, undefined])
})

it('uses current alpha, crop and held-frame priority again on release before dispatching a touch', async () => {
  const { button, canvas, paint, point, host } = setup()
  paint([sleeve, prop])
  expect(readMask(button)[79]).toEqual([0, 59, 66, 100])
  point(62).tap()
  expect(gesture, 'hole').not.toHaveBeenCalled()
  point(58).down()
  point(61).release()
  expect(gesture, 'release in hole').not.toHaveBeenCalled()
  point(58).down()
  paint([sleeve, prop], 3)
  point(58).release()
  expect(gesture, 'paint changed').not.toHaveBeenCalled()
  paint([sleeve, prop])
  point(58).down()
  paint([sleeve, prop], 2, true)
  point(58).release()
  expect(gesture, 'paint changed').not.toHaveBeenCalled()
  paint([sleeve, prop])
  applyPeek(canvas, { inset: 0, clip: { left: .6, right: .6 } })
  point(58).tap()
  expect(readMask(button)[79]).toEqual([])
  applyPeek(canvas)
  await advance(550)
  expect(gesture).not.toHaveBeenCalled()
  expect(detail).not.toHaveBeenCalled()
  point(58).tap()
  paint([sleeve, prop], 3)
  point(58).tap()
  await advance(0)
  expect(gesture.mock.calls.map(call => call[3])).toEqual(['star', 'sleeve'])
  expect(host.openChat).not.toHaveBeenCalled()
  expect(detail).not.toHaveBeenCalled()
})

it('does not downgrade a temporary poster to a head, body or double-click target', async () => {
  const { button, host, point, paint } = setup()
  paint([sleeve, prop], 2, true)
  point(42, 40).tap()
  point(58).tap()
  point(58, 79, 2).tap()
  await advance(800)
  expect(readMask(button)[79]).toEqual([])
  expect(gesture).not.toHaveBeenCalled()
  expect(head).not.toHaveBeenCalled()
  expect(detail).not.toHaveBeenCalled()
  expect(host.openChat).not.toHaveBeenCalled()
  paint()
  point(42, 40).tap()
  await advance(0)
  expect(head).toHaveBeenCalledOnce()
})

it('does not let the previous soothed animation leak into a new confirmed round', async () => {
  replayRounds()
  const { point, canvas, paint } = setup()
  paint([sleeve])
  for (let i = 0; i < 3; i++) {
    point(43).tap()
    await advance(100)
  }
  point(44, 40).tap()
  await advance(100)
  point(44, 40).tap()
  await advance(0)
  expect(canvas.dataset.action).toBe('interaction:soothed')
  await advance(200)
  point(43).tap()
  await advance(0)
  expect(canvas.dataset.action).not.toBe('interaction:soothed')
  expect(detail.mock.calls.map(([stage, round]) => [stage, round])).toEqual([['curious', 1], ['soothed', 1]])
  await advance(600)
  point(43).tap()
  point(43).tap()
  await advance(0)
  expect(report.mock.calls.map(call => call[1])).toEqual([
    'touch.poke.confirmed', 'touch.poke.confirmed', 'touch.poke.confirmed',
    'touch.soothe.confirmed', 'touch.soothe.confirmed',
    'touch.poke.confirmed', 'touch.poke.confirmed', 'touch.poke.confirmed',
  ])
  expect(detail.mock.calls.at(-1)).toEqual(['curious', 2, 'sleeve'])
})
