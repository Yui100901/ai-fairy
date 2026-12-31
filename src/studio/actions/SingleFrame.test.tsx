// @vitest-environment jsdom
import { testPng } from '../../appearance/pngFixture'
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { exactStrip, type Contact } from '../../appearance/atomic'
import { getFrame } from '../../appearance/frame'
import type { Plan } from '../../appearance/pack'
import { peekGeometry } from '../../pet/peekGeometry'
import { alignContact } from '../../pet/Perch'
import { InteractionStage } from './InteractionStage'
import { inspect, rows } from './interactionReview'

const invoke = vi.hoisted(() => vi.fn())
vi.mock('@tauri-apps/api/core', () => ({ invoke, isTauri: () => true }))
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); invoke.mockReset() })

async function show(action: string, markers: Contact[], first = 0, fail?: 'idle' | 'poster') {
  const row = rows.find(r => r.id === action)!
  const target = { key: 'test', label: '测试', packId: 'example' }
  const count = first + 1
  const plan: Plan = {
    requestedAction: action, resolvedAction: action, posterAvailable: fail === 'poster', idleStillId: 1,
    regions: [{ id: 'head', x: .4, y: .1, width: .2, height: .2 }],
    candidates: [{ assetId: 5, kind: 'strip', frameCount: count, perStrip: count, fps: 10,
      hasAudio: false, hasPoster: false, cut: { firstFrame: first, lastFrame: first, mode: 'hold', markers } }],
  }
  const data = new Uint8ClampedArray(40000)
  for (let y = 10; y < 90; y++) {
    for (let x = 10; x < 90; x++) data[(y * 100 + x) * 4 + 3] = 255
  }
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    clearRect() {}, drawImage() {}, getImageData: () => ({ width: 100, height: 100, data }),
  } as unknown as CanvasRenderingContext2D)
  vi.stubGlobal('createImageBitmap', async () => ({ width: count * 100, height: 100, close() {} }))
  invoke.mockImplementation(async (cmd, { assetId }) => {
    if (fail && assetId === 5) throw Error('missing')
    if (cmd === 'read_pack_still') return testPng('image')
    if (cmd === 'read_pack_strip') return testPng('sheet', count)
    throw Error(cmd)
  })
  const review = inspect(plan, target, row.id)
  expect(review.status).toBe('仅静态')
  const view = render(<InteractionStage row={row} target={target}
    results={new Map([[row.id, review]])} others={new Map()} />)
  await act(async () => {})
  const frame = getFrame(view.container.querySelector('canvas')!)!
  expect(frame.interaction?.media).toBe('静态图')
  return frame
}

it.each(['left', 'right'] as const)('keeps a %s grip on a one-cell sheet and on the stage', async side => {
  const frame = await show('interaction:edge-peek-' + side,
    [{ id: 'hand', atMs: 0, x: side === 'left' ? .1 : .9, y: .625 }])
  expect(peekGeometry(side, frame).inset).toBeCloseTo(.16)
  expect(screen.getByLabelText('素材接点 hand').style.top).toBe('60%')
})

it('projects both hands on a single selected cell of a larger sheet', async () => {
  const frame = await show('interaction:ledge-hang', [
    { id: 'left-hand', atMs: 300, x: .3, y: .1 }, { id: 'right-hand', atMs: 301, x: .7, y: .1 },
  ], 3)
  expect(frame.interaction?.markers).toHaveLength(2)
  expect(screen.getAllByLabelText(/素材接点 .*hand/)).toHaveLength(2)
})

it('uses the authored seat instead of the default proportion on a one-cell sheet', async () => {
  const frame = await show('interaction:ledge-sit', [{ id: 'sit', atMs: 0, x: .5, y: .625 }])
  expect(alignContact(frame, .65, 100, true)).toBe(5)
})

it.each(['poster', 'idle'] as const)('discards the grip when a %s replaces the missing sheet', async fail => {
  const frame = await show('interaction:edge-peek-left', [{ id: 'hand', atMs: 0, x: .1, y: .6 }], 0, fail)
  expect(frame.interaction?.markers).toBeUndefined()
  expect(frame.interaction?.selected).toBe(fail === 'idle' ? 'core:idle' : 'poster')
  expect(frame.interaction?.reason).toBe('当前动作素材不可用')
  expect(screen.queryByLabelText('素材接点 hand')).toBeNull()
  expect(invoke).toHaveBeenLastCalledWith('read_pack_still', { packId: 'example', assetId: fail === 'idle' ? 1 : null })
})

it.each([0, 3])('keeps strict duet timing unavailable for a single cell at index %i', first => {
  const plan: Plan = {
    requestedAction: 'duet:give', resolvedAction: 'duet:give', regions: [], posterAvailable: false, idleStillId: null,
    candidates: [{ kind: 'strip', assetId: 5, frameCount: first + 1, fps: 10, perStrip: 6,
      hasAudio: false, hasPoster: false, cut: { firstFrame: first, lastFrame: first, mode: 'once',
        markers: [{ id: 'release', atMs: first * 100 + 1, x: .33, y: .5 }] } }],
  }
  expect(exactStrip(plan, plan.candidates[0]!, 'release')).toBe(false)
})
