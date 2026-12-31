// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ActionId } from '../../appearance/actionProtocol'
import type { Plan } from '../../appearance/pack'
import { ScorePreview } from '../../play/ScorePreview'
import { stagePlan } from '../../play/stagePlan'
import { sample } from '../../play/score'
import { defaults } from '../../profiles/model'
import { inspectDocument } from './Rehearsal'
import type { AuthorApi } from './api'
import { addAtom, addGroup, blankDocument, setBinding } from './builder'

const renderPlan = vi.hoisted(() => vi.fn())
vi.mock('../../appearance/Fairy', () => ({
  Fairy: () => <span>正式目录</span>,
  WardrobeFrame: (props: { plan: Plan; packId: string; action: string }) => {
    renderPlan(props)
    return <span>{props.packId + '/' + props.action}</span>
  },
}))
beforeEach(() => {
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) { this.open = true },
    close(this: HTMLDialogElement) { this.open = false },
  })
})
afterEach(() => { cleanup(); renderPlan.mockClear() })

function plan(pack: string, action: ActionId): Plan {
  const base: Plan = { requestedAction: action, resolvedAction: action, posterAvailable: false,
    idleStillId: null, regions: [], candidates: [] }
  if (pack === 'fox') return { ...base, candidates: [{ assetId: 2, kind: 'strip', frameCount: 24,
    fps: 20, perStrip: 12, hasAudio: false, hasPoster: false, cut: { mode: 'once', markers: [], firstFrame: 2 } }] }
  return { ...base, preferred: '3d', model: { assetId: 4, type: 'glb',
    view: { x: 0, y: 0, yaw: 0, zoom: 1 }, clips: {}, expressions: [], animations: [{ name: 'Bite', duration: .9 }] },
    modelBinding: { packId: pack, revision: 'r1', slots: [{ action, clips: [
      { index: 0, weight: 1, cut: { mode: 'once', markers: [], inMs: 100, outMs: 900 } },
    ] }] } }
}

it('pins native draft plans for a strip and clip zero in a mixed virtual handoff', async () => {
  const document = blankDocument('snacks')
  const bite = addAtom(document.library, true)
  const duet = addGroup(document.library, 'duet', bite.id)
  // Both roles use the new local atomic action. It has no live catalog row.
  expect(duet.segments[0]!.steps.filter(s => s.kind === 'body').map(s => s.action)).toEqual([bite.id, bite.id])
  delete bite.fallback
  delete document.library.dependencies
  setBinding(document, 'fox', bite.id, [{ asset: 'cookie', firstFrame: 2 }])
  setBinding(document, 'moon', bite.id, [{ clip: 0, inMs: 100, outMs: 900 }])
  const cast = defaults().pets.slice(0, 2).map((pet, i) => ({ ...pet, packId: i ? 'moon' : 'fox' }))
  const rehearse = vi.fn<AuthorApi['rehearse']>(async (doc, requests) => ({
    library: doc.library, warnings: [], plans: requests.map(request => plan(request.appearanceId, request.actionId)),
  }))
  const inspection = await inspectDocument(document, duet.id, 'snacks', cast, true, { rehearse })
  expect(rehearse).toHaveBeenCalledExactlyOnceWith(document, [
    { appearanceId: 'fox', actionId: bite.id }, { appearanceId: 'moon', actionId: bite.id },
  ])
  expect(inspection.support).toBe('full')
  expect(inspection.details.join(' ')).toMatch(/GLB #0/)
  const score = inspection.score!
  expect(sample(score, 1500).roles[1]!.message).toBe('被发现啦！')
  const props = { cast, score, autoPlay: false, still: false, close: vi.fn() }
  const view = render(<ScorePreview {...props} draftSource="snacks" />)
  expect(screen.getByText('fox/snacks:bite')).toBeTruthy()
  expect(screen.getByText('moon/snacks:bite')).toBeTruthy()
  expect(renderPlan.mock.calls[0]![0].plan.candidates[0].cut.firstFrame).toBe(2)
  expect(renderPlan.mock.calls[1]![0].plan.modelBinding.slots[0].clips[0].index).toBe(0)
  expect(renderPlan.mock.calls.every(([frame]) => !frame.listen)).toBe(true)
  view.rerender(<ScorePreview {...props} />)
  expect(screen.getAllByText('正式目录')).toHaveLength(2)
})

it('matches a calibrated strip and model at both handoff boundaries, rejecting missing joints', async () => {
  const document = blankDocument('tea')
  const bite = addAtom(document.library, true)
  delete bite.fallback
  delete document.library.dependencies
  bite.durationMs = 1600
  bite.markers = [{ id: 'give', atMs: 400 }, { id: 'receive', atMs: 1200 }]
  const duet = addGroup(document.library, 'duet')
  const cast = defaults().pets.slice(0, 2).map((pet, i) => ({ ...pet, packId: i ? 'moon' : 'fox' }))
  const flat = plan('fox', bite.id)
  flat.candidates[0]!.cut!.markers = [
    { id: 'give', atMs: 300, x: .6, y: .4 }, { id: 'receive', atMs: 900, x: .7, y: .4 },
  ]
  const model = plan('moon', bite.id)
  const cut = model.modelBinding!.slots[0]!.clips[0]!.cut
  cut.markers = [{ id: 'give', atMs: 300, node: 'hand' }, { id: 'receive', atMs: 700, node: 'hand' }]
  setBinding(document, 'fox', bite.id, [{ asset: 'cookie', ...flat.candidates[0]!.cut }])
  setBinding(document, 'moon', bite.id, [{ clip: 0, ...cut }])
  const drafts = { rehearse: async () => ({ library: document.library, warnings: [], plans: [flat, model] }) }
  const inspect = () => inspectDocument(document, duet.id, 'tea', cast, false, drafts)
  const ready = await inspect()
  expect(ready.support).toBe('full')
  const [flight] = stagePlan(ready.score!, cast).flights
  expect(flight?.from).toMatchObject({ slot: 1, marker: 'give', atMs: 400 })
  expect(flight?.to).toMatchObject({ slot: 0, marker: 'receive', atMs: 1200 })
  delete cut.markers[0]!.node
  expect((await inspect()).support).toBe('unavailable')
})

it('keeps an ordinary choice and reports a missing receipt zone during silent rehearsal', async () => {
  const doc = blankDocument('mail')
  const group = addGroup(doc.library, 'receipt')
  const result = await inspectDocument(doc, group.id, 'mail', [defaults().pets[0]!], false)
  expect(result.details.join(' ')).toContain('star · 当前形象缺少可签收的原姿势热区')
  expect(result.score?.steps.some(step => step.text === '那我先收好啦。')).toBe(true)
})
