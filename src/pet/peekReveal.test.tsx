// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { getFrame, setFrame, type RenderFrame } from '../appearance/frame'
import { packAdapter } from '../appearance/packAdapter'
import { pets } from '../preview/model'
import { defaults } from '../profiles/model'
import { FloatingPet } from './FloatingPet'
import { usePeek } from './dock'
import { zoneAt } from './gesture'
import { readMask } from './hitMap'
import { useEdgeHand, useEdgeStage, usePeekOffset } from './interactionPhase'

const visual = { ...defaults().pets[0]!, packId: 'reveal' }
let docked: Side
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(), isTauri: () => true }))
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {} }))
vi.mock('../profiles/useProfiles', () => ({ useVisual: () => ({ value: visual }) }))
vi.mock('./dock', async original => ({
  ...await original<typeof import('./dock')>(),
  useDock: () => ({ active: true, peek: docked, detach: vi.fn(), tryDock: async () => false }),
}))
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

type Side = 'left' | 'right'
const size = 164, width = 176, left = 6
const wait = (ms: number) => act(() => vi.advanceTimersByTime(ms))

// The same 100% viewport and 150% DPI as the reported quick grab, using
// only a synthetic silhouette. Hand and head leave separate transparent gaps.
function pose(side: Side, action: string, dx = 0, dy = 0): RenderFrame {
  const edge = 246
  const data = new Uint8ClampedArray(edge * edge * 4)
  const right = side === 'right'
  for (let i = 0; i < edge * edge; i++) {
    const x = (right ? edge - i % edge - .5 : i % edge + .5) / 1.5 - dx
    const y = (Math.floor(i / edge) + .5) / 1.5 - dy
    if (x >= 28 && x < 116 && y >= 20 && y < 80 ||
        x >= 30 && x < 42 && y >= 102 && y < 114 ||
        x >= 56 && x < 104 && y >= 80 && y < 156) data[i * 4 + 3] = 255
  }
  return {
    mask: vi.fn(() => ({ width: edge, height: edge, data })),
    alphaAt: (x, y) => data[(Math.floor(y * edge) * edge + Math.floor(x * edge)) * 4 + 3]!,
    flat: { catalogRevision: 4 }, copyTo() {}, aspect: 1, rect: { x: 0, y: 0, width: 1, height: 1 },
    regions: [
      { id: 'head', x: (right ? 48 : 28) / size, y: 20 / size, width: 88 / size, height: 60 / size },
      { id: 'body', x: 0, y: .5, width: 1, height: .5 },
    ],
    interaction: { request: action, selected: action, media: '精灵图',
      markers: [{ id: 'hand', atMs: 0, x: right ? 80 / 88 : 8 / 88, y: 88 / 136 }] },
  }
}

// jsdom has no CSS layout. Apply the same stage translations when measuring
// the screen box for the production mask and pointer handlers.
function project(canvas: HTMLCanvasElement, root: HTMLElement) {
  vi.spyOn(canvas, 'getBoundingClientRect').mockImplementation(() => {
    const [x, y] = (root.style.getPropertyValue('--peek-offset') || root.style.getPropertyValue('--edge-hand')).split(' ')
    return new DOMRect(left + (parseFloat(x!) || 0), parseFloat(y!) || 0, size, size)
  })
}

function surface(side: Side) {
  vi.useFakeTimers()
  const root = { current: document.createElement('main') }
  Object.defineProperties(root.current, { clientWidth: { value: width }, clientHeight: { value: size + 36 } })
  const canvas = document.createElement('canvas')
  root.current.append(canvas)
  const view = renderHook((near: boolean) => {
    const collapsed = usePeek(undefined, side, false, false, false, undefined, near)
    const edge = useEdgeStage(side, !!collapsed)
    usePeekOffset(root, collapsed ? side : undefined, width, { size, left }, edge && side)
    useEdgeHand(root, edge && side, width, { size, left }, 'owner/1')
    return edge?.action
  }, { initialProps: false })
  project(canvas, root.current)
  const row = () => readMask(root.current)[108]!
  const point = (x: number) => zoneAt(canvas, side === 'right' ? width - x : x, 108.5)
  wait(220)
  expect(view.result.current).toBe('interaction:edge-peek-' + side)
  setFrame(canvas, pose(side, view.result.current!))
  view.rerender(true)
  return { canvas, view, row, point }
}

it.each(['left', 'right'] as const)('keeps the marked %s hand in place during approach and release', side => {
  const { canvas, view, row, point } = surface(side)
  wait(119)
  const before = row()
  expect(before).toEqual(side === 'right' ? [99, 147, 161, 173] : [2, 14, 28, 76])
  expect(point(7.5)).toBe('body')
  expect(point(20.5)).toBeNull()
  wait(1)
  expect(view.result.current).toBe('interaction:edge-show-' + side)
  expect(row()).toEqual(before)
  expect(point(7.5)).toBe('body')
  for (const [elapsed, dx, dy] of [[0, 0, 0], [167, 4, 6], [332, 8, -4]] as const) {
    wait(elapsed)
    const frame = pose(side, view.result.current!, dx, dy)
    setFrame(canvas, frame)
    expect(row()).toEqual(before)
    expect(canvas.getBoundingClientRect().top + dy).toBe(0)
    expect(point(7.5)).toBe('body')
    expect(point(20.5)).toBeNull()
    expect(canvas.style.clipPath).toBe('')
    expect(frame.mask).toHaveBeenCalledOnce()
  }
  wait(1)
  expect(view.result.current).toBeUndefined()
  expect(point(7.5)).toBeNull()
  expect(canvas.getBoundingClientRect().left).toBe(left)
  view.rerender(false)
  wait(650)
  expect(view.result.current).toBe('interaction:edge-hide-' + side)
})

it.each(['left', 'right'] as const)('keeps a head-only %s pack grabbable only at the aligned hand', side => {
  const { canvas, view, point } = surface(side)
  wait(120)
  const show = pose(side, view.result.current!, 4, 6)
  show.regions = show.regions.slice(0, 1)
  setFrame(canvas, show)
  expect(point(7.5)).toBe('body')
  expect(point(20.5)).toBeNull()
  expect(point(42)).toBeNull()
  expect(show.mask).toHaveBeenCalledOnce()
  setFrame(canvas, { ...show, interaction: { ...show.interaction!, markers: [] } })
  expect(point(46)).toBeNull()
})

it('forgets the old crop and contact if opening expires before a late paint', () => {
  const { canvas, view, row, point } = surface('left')
  wait(120)
  setFrame(canvas, null)
  expect(row()).toEqual([])
  expect(canvas.style.clipPath).toBe('')
  expect(canvas.getBoundingClientRect().left).toBe(left)
  setFrame(canvas, pose('left', view.result.current!))
  expect(point(7.5)).toBeNull()
  expect(point(42)).toBe('body')
})

it('limits the correction to avoid losing a wider drawing beyond the screen edge', () => {
  const { canvas, view, point } = surface('left')
  wait(120)
  const wider = pose('left', view.result.current!)
  // Add an opaque pixel at the left edge and re-express the same hand
  // contact relative to the new bounds. Only the 6 px margin can be used.
  const pixels = wider.mask!()
  pixels.data[4 * pixels.width * 60 + 3] = 255
  wider.interaction!.markers = [{ id: 'hand', atMs: 0, x: 36 / 116, y: 88 / 136 }]
  setFrame(canvas, wider)
  expect(canvas.getBoundingClientRect().left).toBe(0)
  expect(point(7.5)).toBeNull()
  expect(point(36)).toBe('body')
})

it.each(['missing', 'transparent', 'other-hand', 'other-pack-revision', 'fallback', 'poster'])(
  'drops the old contact for a %s show frame', kind => {
    const { canvas, view, point } = surface('right')
    wait(120)
    const frame = pose('right', view.result.current!)
    const cue = frame.interaction!
    if (kind === 'missing') cue.markers = []
    if (kind === 'transparent') cue.markers = [{ id: 'hand', x: .76, y: .65, atMs: 0 }]
    if (kind === 'other-hand') cue.markers = [{ ...cue.markers![0]!, id: 'left-hand' }]
    if (kind === 'other-pack-revision') frame.flat!.catalogRevision = 5
    if (kind === 'fallback') cue.selected = 'core:idle'
    if (kind === 'poster') frame.placeholder = true
    setFrame(canvas, frame)
    expect(canvas.getBoundingClientRect().left).toBe(left)
    expect(point(7.5)).toBeNull()
  })

const grabs = (['left', 'right'] as const).flatMap(side => [0, 120, 150, 199, 200, 245, 300, 650].map(at => ({ side, at })))
it.each(grabs)('starts a $side drag only from a painted hand $at ms after approaching', async ({ side, at }) => {
  vi.useFakeTimers()
  vi.stubGlobal('BroadcastChannel', undefined)
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  docked = side
  vi.spyOn(packAdapter, 'start').mockImplementation(ctx => {
    const action = ctx.atomic?.action ?? ctx.action
    // Upper bound of the observed Windows load gap. On the second
    // show frame the old contact is transparent and must pass through.
    if (action.startsWith('interaction:edge-show-')) {
      window.setTimeout(() => ctx.publish(() => {
        const frame = pose(side, action, 4, 6)
        if (at === 245) frame.regions = frame.regions.slice(0, 1)
        return frame
      }), 80)
      window.setTimeout(() => ctx.publish(() => {
        const frame = pose(side, action, 12)
        frame.interaction!.markers = []
        return frame
      }), 150)
    } else void Promise.resolve().then(() => ctx.publish(() => pose(side, action)))
    return { dispose() {} }
  })
  const drag = vi.fn(async () => {})
  const host = { list: vi.fn(), watch: vi.fn(), show: vi.fn(), drag }
  const ui = render(<FloatingPet host={host} pet={pets[0]} />)
  const canvas = ui.container.querySelector('canvas')!
  const root = canvas.closest('main')!
  const button = canvas.closest('button')!
  project(canvas, root)
  await act(async () => { await vi.advanceTimersByTimeAsync(240) })
  expect(getFrame(canvas)?.interaction?.request).toBe('interaction:edge-peek-' + side)
  fireEvent.mouseEnter(button)
  if (at >= 120) await act(async () => { await vi.advanceTimersByTimeAsync(120) })
  if (at > 120) await act(async () => { await vi.advanceTimersByTimeAsync(at - 120) })
  const expected = at < 200 ? 'interaction:edge-peek-' + side : at < 620 ? 'interaction:edge-show-' + side : 'idle'
  expect(getFrame(canvas)?.interaction?.request).toBe(expected)
  expect(!!canvas.style.clipPath).toBe(at < 200)
  const attempt = async (x: number) => {
    const pointer = { clientX: side === 'right' ? width - x : x, clientY: 108.5,
      button: 0, pointerType: 'mouse', pointerId: 7, isPrimary: true }
    await act(async () => {
      fireEvent.pointerDown(button, { ...pointer, buttons: 1 })
      fireEvent.pointerMove(button, { ...pointer, buttons: 1, clientX: width / 2 })
      fireEvent.pointerUp(button, { ...pointer, clientX: width / 2 })
    })
  }
  await attempt(20.5)
  if (at >= 270) await attempt(7.5)
  if (at === 245) await attempt(42) // Opaque torso outside the author’s head-only region.
  expect(drag).not.toHaveBeenCalled()
  await attempt(at < 270 ? 7.5 : expected === 'idle' ? 42 : 54)
  expect(drag).toHaveBeenCalledOnce()
  expect(root.style.getPropertyValue('--edge-hand')).toBe('')
})
