// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { patchBinding, readBindings, type BindingLayer } from '../../appearance/catalog'
import { resolveAction, type Plan } from '../../appearance/pack'
import { stagePlan } from '../../play/stagePlan'
import { defaults } from '../../profiles/model'
import { ActionWorkbench } from './ActionWorkbench'
import { mockAuthor } from './fixture.test-helper'
import { InteractionDesigner } from './InteractionDesigner'
import { InteractionStage } from './InteractionStage'
import { handoff, inspect, matches, rows, sequence } from './interactionReview'

vi.mock('../../appearance/catalog', async initial => ({
  ...await initial<typeof import('../../appearance/catalog')>(),
  patchBinding: vi.fn(), readBindings: vi.fn(),
}))
vi.mock('../../appearance/pack', async initial => ({
  ...await initial<typeof import('../../appearance/pack')>(), resolveAction: vi.fn(),
}))
vi.mock('../../appearance/Fairy', () => ({
  Fairy: () => <div>姿态示意</div>,
  WardrobeFrame: ({ action, packId, listen }: { action: string; packId: string; listen: boolean }) =>
    <div data-testid="preview">{packId + '/' + action + '/' + (listen ? 'audio' : 'muted')}</div>,
}))

const pets = defaults().pets.slice(0, 2).map((p, i) => ({ ...p, name: '同名', packId: 'pack-' + i }))
const actor = { key: 'alpha', label: '甲', packId: 'pack-0', pet: pets[0] }
const second = { key: 'beta', label: '乙', packId: 'pack-1', pet: pets[1] }
function plan(id: string, contact = ''): Plan {
  return {
    resolvedAction: id, requestedAction: id, regions: [], posterAvailable: false, idleStillId: 1,
    candidates: [{ kind: 'strip', assetId: 5, perStrip: 6, fps: 10, frameCount: 6, hasAudio: false, hasPoster: false,
      cut: { mode: 'once', markers: contact ? [{ id: contact, x: .3, y: .9, atMs: 300 }] : [] } }],
  }
}
const change = async (label: string, value: string) => act(async () => {
  fireEvent.change(screen.getByLabelText(label), { target: { value } })
})
const click = async (name: string | RegExp) => act(async () => {
  fireEvent.click(screen.getByText(name, { selector: 'button' }))
})
afterEach(() => { cleanup(); vi.useRealTimers(); vi.resetAllMocks() })

it('explains single-frame, missing, inherited and model candidates without trusting filenames', () => {
  const name = 'interaction:land-soft'
  const direct = plan(name)
  expect(inspect(direct, actor, name).status).toBe('专用素材')
  expect(inspect({ ...direct, resolvedAction: 'core:happy' }, actor, name).status).toBe('复用或替代')
  expect(inspect({ ...direct, candidates: [] }, actor, name).status).toBe('缺失或无效')
  direct.candidates[0]!.cut!.lastFrame = 0
  expect(inspect(direct, actor, name).status).toBe('仅静态')
  const model = { assetId: 8, type: 'glb' as const, animations: [{ name: 'land-soft', duration: 1 }],
    view: { x: 0, y: 0, zoom: 1, yaw: 0 }, clips: {}, expressions: [] }
  const three: Plan = { ...direct, preferred: '3d', model, modelBinding: {
    packId: actor.packId, revision: 'v1', slots: [{ action: name, clips: [
      { index: 0, weight: 1, cut: { mode: 'once', markers: [] } },
    ] }],
  } }
  expect(inspect(three, actor, name).detail).toContain('GLB 片段 0')
  expect(matches({ model, assets: [], bones: [], nodes: [] }, rows.find(row => row.id === name)!.atom))
    .toEqual(['clip/0'])
})

it('requires both actual hand contacts on the same catalog revision for an exact transfer', () => {
  const give = plan('duet:give', 'release'), receive = plan('duet:open', 'catch')
  const result = stagePlan(handoff(give, receive), pets)
  expect(result.flights[0]).toMatchObject({ from: { slot: 0, atMs: 400 }, to: { slot: 1, atMs: 800 } })
  expect(() => stagePlan(handoff(give, plan('duet:open')), pets)).toThrow(/接点/)
  expect(() => stagePlan(handoff({ ...give, catalogRevision: 1 }, { ...receive, catalogRevision: 2 }), pets))
    .toThrow(/目录/)
})

it('opens from the action workbench, matches a cut, undoes changes and updates only the selected actor', async () => {
  const { api } = mockAuthor()
  const saved = new Map<string, BindingLayer>()
  api.media.mockResolvedValue({ assets: [
    { key: 'idle', kind: 'still', frameCount: 1, fps: 0, aliases: [] },
    { key: 'land-soft', kind: 'strip', frameCount: 12, fps: 16, aliases: [] },
  ], bones: [], nodes: [] })
  vi.mocked(resolveAction).mockImplementation(async (_pack, id, source) => {
    const direct = saved.get(source?.petId + '/' + id)
    return direct ? plan(id) : { ...plan('core:idle'), requestedAction: id }
  })
  vi.mocked(readBindings).mockImplementation(async (pet, _, id) => [saved.get(pet + '/' + id) ?? null, null])
  vi.mocked(patchBinding).mockImplementation(async patch => {
    saved.set(patch.petId + '/' + patch.actionId, 'candidates' in patch.change ? patch.change.candidates : null)
    return patch.catalogRevision + 1
  })
  const onDirty = vi.fn()
  render(<ActionWorkbench api={api} pets={pets} packs={[]} confirm={vi.fn()} visible onBusy={vi.fn()} onDirty={onDirty} />)
  await click('按互动设计角色')
  await click('抛掷落地')
  const list = within(screen.getByLabelText('互动制作清单'))
  const landing = () => list.getByText('轻落地', { selector: 'strong' }).closest('button')!
  expect(landing().textContent).toContain('同名建议')
  await act(async () => { fireEvent.click(landing()) })
  expect(screen.getByTestId('preview').textContent).toContain('pack-0/interaction:land-soft/muted')
  await click(/采用同名建议/)
  await change('末帧', '5')
  expect(onDirty).toHaveBeenLastCalledWith(true)
  expect((screen.getByLabelText('检查对象') as HTMLSelectElement).disabled).toBe(true)
  expect(patchBinding).not.toHaveBeenCalled()
  await click('撤销上次编辑')
  expect((screen.getByLabelText('末帧') as HTMLInputElement).value).toBe('11')
  await change('末帧', '5')
  await click('确认保存这一步')
  expect(patchBinding).toHaveBeenCalledWith(expect.objectContaining({
    petId: pets[0]!.id, appearanceId: 'pack-0', actionId: 'interaction:land-soft', sourceId: 'builtin',
    catalogRevision: 7, change: { type: 'replace', candidates: [
      { asset: 'land-soft', firstFrame: 0, lastFrame: 5, mode: 'once', weight: 1, markers: [] },
    ] },
  }))
  expect(onDirty).toHaveBeenLastCalledWith(false)
  expect(landing().textContent).toContain('专用素材')
  await change('检查对象', 'pet/' + pets[1]!.id)
  expect(landing().textContent).toContain('复用或替代')
  await change('检查对象', 'pet/' + pets[0]!.id)
  await change('映射方式', 'inherit')
  await click('确认保存这一步')
  expect(patchBinding).toHaveBeenLastCalledWith(expect.objectContaining({ change: { type: 'inherit' } }))
  expect(api.publish).not.toHaveBeenCalled()
})

it('retains unsaved changes on a stale revision without granting permission to write them', async () => {
  const { api } = mockAuthor()
  vi.mocked(readBindings).mockResolvedValue([null, null])
  vi.mocked(resolveAction).mockResolvedValue(plan('core:idle'))
  const panel = (revision: number) => <InteractionDesigner api={api} pets={pets} packs={[]} close={vi.fn()}
    revision={revision} visible onBusy={vi.fn()} onDirty={vi.fn()} />
  const view = await act(async () => render(panel(1)))
  await change('映射方式', 'skip')
  await act(async () => view.rerender(panel(2)))
  expect((screen.getByLabelText('映射方式') as HTMLSelectElement).value).toBe('skip')
  expect((screen.getByText('确认保存这一步') as HTMLButtonElement).disabled).toBe(true)
  await click('放弃修改并重读')
  expect((screen.getByLabelText('映射方式') as HTMLSelectElement).value).toBe('inherit')
  expect(patchBinding).not.toHaveBeenCalled()
})

it('uses selected stage order and discards pending cues on regrab, missing support and role swap', async () => {
  vi.useFakeTimers()
  const props = { target: actor, peer: second, results: new Map(), others: new Map() }
  const renderRow = (id: string) => <InteractionStage key={id} row={rows.find(r => r.id === id)!} {...props} />
  const stage = render(renderRow('interaction:edge-hide'))
  await change('模拟屏边', 'right')
  await click('连续试演')
  expect(screen.getByText('interaction:edge-hide-right')).toBeTruthy()
  await click('中途抓取')
  act(() => vi.advanceTimersByTime(9000))
  expect(screen.getByText('core:dragging')).toBeTruthy()
  stage.rerender(renderRow('interaction:ledge-sit'))
  await click('移除支撑')
  expect(screen.getByText('interaction:falling')).toBeTruthy()
  act(() => vi.advanceTimersByTime(1600))
  expect(screen.getByText('interaction:land-soft')).toBeTruthy()
  stage.rerender(renderRow('duet:give'))
  expect(screen.getByText(/简化分工/)).toBeTruthy()
  await click('交换分工')
  expect(screen.getByText('乙').parentElement?.textContent).toContain('duet:give')
  const order = sequence('flight', 'left', true).map(step => step.id)
  expect(order.filter(id => id === 'interaction:land-hard')).toHaveLength(1)
  expect(order.indexOf('interaction:collision')).toBeLessThan(order.indexOf('interaction:land-hard'))
  expect(resolveAction).not.toHaveBeenCalled()
})
