// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { RenderFrame } from '../appearance/frame'
import type { Plan } from '../appearance/pack'
import { defaults } from '../profiles/model'
import { hang, hangHands, perchBody, perchHint, seat, seatChoice, walkingHint } from '../social/perch'
import { alignContact, PerchControls } from './Perch'

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }))
vi.mock('@tauri-apps/api/core', () => ({ invoke }))
afterEach(() => { cleanup(); invoke.mockReset() })
const visual = { ...defaults().pets[0]!, packId: 'sample-seat' }
const strip = { kind: 'strip', cut: { markers: [{ id: 'sit', y: .625, atMs: 0 }] } }
const plan = { requestedAction: seat, resolvedAction: seat, candidates: [strip] } as Plan

// A synthetic 20x20 sprite with unequal transparent margins. The mark
// sits at 2 + 16 * 0.625 = 12, independently of render and device scale.
function sample(scale: number) {
  const w = 20 * scale
  const data = new Uint8ClampedArray(w * w * 4)
  for (let y = 2 * scale; y < 18 * scale; y++) {
    for (let x = 3 * scale; x < 16 * scale; x++) data[(y * w + x) * 4 + 3] = 255
  }
  return {
    mask: () => ({ data, width: w, height: w }),
    rect: { x: 0, y: 0, width: 1, height: 1 }, regions: [],
    interaction: { request: seat, selected: seat, media: '精灵图', markers: strip.cut.markers },
    aspect: 1, alphaAt: () => 255, copyTo: () => {},
  } satisfies RenderFrame
}

it.each([2, 3])('projects seat and standing baselines at %i times the source resolution', scale => {
  const frame = sample(scale)
  for (const size of [80, 160, 320]) {
    expect(perchBody(frame, size, 20, 10)).toEqual([20 + .15 * size, 10 + .1 * size, .65 * size, .8 * size])
    expect(alignContact(frame, .6, size, true)).toBe(0)
    expect(alignContact(frame, .65, size, true)).toBe(.05 * size)
    expect(alignContact(frame, .95, size, false)).toBe(.05 * size)
    expect(alignContact(frame, 0, size, true)).toBe(-.1 * size)
  }
  expect(alignContact({ ...frame, project: () => ({ x: .3, y: .65 }),
    interaction: { ...frame.interaction, markers: [{ id: 'sit', atMs: 0, bone: 'hips' }] } }, .6, 100, true)).toBe(-5)
})

it('uses the current binding, explains missing anchors and never treats idle as a seat', () => {
  expect(seatChoice(visual, plan).anchor).toBe(.625)
  expect(seatChoice(visual, { ...plan, resolvedAction: 'core:idle' })).toMatchObject({ anchor: 1 })
  expect(seatChoice(visual, { ...plan, candidates: [{ ...plan.candidates[0]!, cut: undefined }] }).note).toContain('比例')
  expect(perchHint('top')).toContain('上沿')
  expect(perchHint('bottom')).toContain('下沿')
  expect(perchHint('none')).toContain('没有')
  expect(perchHint()).toBe('')
})

it.each(['top', 'bottom'] as const)('issues explicit posture requests from the %s menu', async edge => {
  const select = vi.fn()
  invoke.mockResolvedValue(plan)
  await act(async () => { render(<PerchControls support={{ edge, anchor: 1, pose: 'stand' }} visual={visual} select={select} />) })
  expect(invoke).toHaveBeenCalledWith('resolve_pack_action',
    { petId: visual.id, packId: visual.packId, sourceId: 'builtin', action: seat })
  for (const name of ['坐下', '站立', '离开窗沿']) fireEvent.click(screen.getByRole('button', { name }))
  expect(select.mock.calls).toEqual([['sit', .625], ['stand'], ['leave']])
})

it('keeps the leave command available even when no drawing can be loaded', async () => {
  const select = vi.fn()
  invoke.mockRejectedValue(new Error('missing'))
  await act(async () => { render(<PerchControls support={{ edge: 'bottom', anchor: 1, pose: 'stand' }} visual={visual} select={select} />) })
  expect(screen.getByRole('status').textContent).toContain('使用站姿')
  fireEvent.click(screen.getByRole('button', { name: '离开窗沿' }))
  expect(select).toHaveBeenCalledWith('leave')
})

it('offers manual direction and stop when space is tight and does not infer a walking clip from a static fallback', async () => {
  const select = vi.fn()
  invoke.mockResolvedValue(plan)
  await act(async () => { render(<PerchControls support={{ edge: 'bottom', anchor: 1, pose: 'stand', walkBlocked: true }} visual={visual} select={select} />) })
  expect(screen.getByRole('status').textContent).toContain('空间不足')
  for (const name of ['向左走', '向右走', '停步']) fireEvent.click(screen.getByRole('button', { name }))
  expect(select.mock.calls).toEqual([['left'], ['right'], ['stop']])
  const request = 'interaction:ledge-walk-left'
  const frame = { ...sample(2), interaction: { request, selected: request, media: '精灵图', markers: [{ id: 'foot', atMs: 0, y: .95 }] } }
  expect(alignContact(frame, .9, 100, false)).toBe(4)
  expect(walkingHint('left', true, frame)).toBe('← 左行')
  frame.interaction.media = '静态图'
  expect(walkingHint('left', true, frame)).toContain('静态替代')
  frame.interaction.media = '精灵图'
  frame.interaction.selected = 'core:moving'
  expect(walkingHint('left', true, frame)).toContain('通用步态')
  expect(walkingHint('right', false)).toContain('通用动作')
})

it('offers a grip, then lets a hanging pet release either edge explicitly', async () => {
  const select = vi.fn()
  invoke.mockResolvedValue(plan)
  const ui = render(<PerchControls support={{ edge: 'bottom', anchor: 1, pose: 'stand' }} visual={visual} select={select} />)
  await act(async () => {})
  fireEvent.click(screen.getByRole('button', { name: '双手悬挂' }))
  ui.rerender(<PerchControls support={{ edge: 'bottom', anchor: .25, pose: 'hang' }} visual={visual} select={select} />)
  expect(screen.getByRole('status').textContent).toContain('下沿 · 双手悬挂')
  fireEvent.click(screen.getByRole('button', { name: '松手' }))
  expect(select.mock.calls).toEqual([['hang'], ['leave']])
})

it('uses both hands from the actual silhouette, rejecting ambiguous, missing or folded grips', () => {
  const left = { id: 'left-hand', atMs: 0, x: .2, y: .25 }
  const right = { id: 'right-hand', atMs: 1, x: .8, y: .25 }
  const frame = { ...sample(2), interaction: { request: hang, selected: hang, media: '静态图', markers: [left, right] } }
  expect(hangHands(frame, 200)).toEqual([[.2, .25], [.8, .25]])
  expect(alignContact(frame, .25, 200, false, hang)).toBe(-10)
  const full = { ...frame, mask: () => ({ width: 10, height: 10, data: new Uint8ClampedArray(400).fill(255) }) }
  expect(hangHands(full, 100, undefined, { body: [0, 30, 100, 40], top: 0 })).toBeUndefined()
  expect(hangHands(full, 100, undefined, { body: [0, 0, 100, 100], top: 0 })).toBeDefined()
  expect(hangHands(full, 100, undefined, { body: [0, 0, 100, 100], top: 0, anchor: .1 })).toBeUndefined()
  for (const markers of [[left], [left, right, left], [left, { ...right, x: .2 }], [left, { ...right, y: .5 }]]) {
    expect(hangHands({ ...frame, interaction: { ...frame.interaction, markers } }, 200)).toBeUndefined()
  }
  const model = { ...frame, interaction: { ...frame.interaction, markers: [
    { id: 'left-hand', atMs: 0, bone: 'l' }, { id: 'right-hand', atMs: 1, node: 'r' }] } }
  expect(hangHands(model, 200)).toBeUndefined()
  const projected = hangHands({ ...model, project: key => ({ x: key === 'bone:l' ? .28 : .67, y: .3 }) }, 200)
  expect(projected?.[0][0]).toBeCloseTo(.2)
  expect(projected?.[1][0]).toBeCloseTo(.8)
  expect(projected?.[0][1]).toBeCloseTo(.25)
})

it.each([['climb', 'hand', .25, .33], ['jump', 'foot', .9, .85]] as const)(
  'aligns %s with the right contact and clears stale or generic offsets', (motion, id, y, target) => {
    const selected = 'interaction:ledge-' + motion, request = selected + '-right'
    const drawn = { request, selected, media: '精灵图', markers: [{ id, x: .5, y, atMs: 0 }] }
    const frame = { ...sample(2), interaction: drawn }
    expect(alignContact(frame, target, 100, false, request)).toBe(3)
    expect(alignContact(frame, target, 100, false, selected)).toBe(0)
    expect(alignContact({ ...frame, interaction: { ...drawn, selected: 'core:moving' } }, target, 100, false, request)).toBe(0)
  })
