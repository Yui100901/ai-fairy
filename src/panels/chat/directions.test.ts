import { expect, it, vi } from 'vitest'
import { builtinSnapshot } from '../../appearance/catalog'
import { defaults } from '../../profiles/model'
import { choices, replyStream, resolveDirection } from './directions'

const plan = vi.hoisted(() => vi.fn())
vi.mock('../../appearance/pack', () => ({ resolveAction: plan }))

it('executes only visible UTF-16 anchors once and drops unknown aliases, overlaps and repeated frames', () => {
  const play = vi.fn()
  const turn = replyStream(2, false, play, vi.fn())
  const packet = JSON.stringify({ seq: 1, text: '你好🌙呀', anchors: [[0, 1], [0, 1], [2, 2], [3, -1], [4, 0]] })
  expect(turn.append(packet) + turn.append(packet)).toBe('你好🌙呀')
  expect(play).not.toHaveBeenCalled()
  turn.visible(2)
  turn.visible(2)
  expect(play.mock.calls).toEqual([[1]])
  turn.visible(5)
  expect(play.mock.calls).toEqual([[1], [0]])
  expect(() => turn.append(JSON.stringify({ seq: 3, text: '跳号', anchors: [] }))).toThrow()
  const second = JSON.stringify({ seq: 2, text: '后续', anchors: [[5, 1]] })
  turn.finish()
  expect(turn.append(second)).toBe('后续')
  turn.visible(7)
  expect(play).toHaveBeenCalledTimes(2)
})

it('scopes a direct turn to published, permitted, matching single-actor choices and bounded labels', () => {
  const pet = defaults().pets[0]!
  const item = builtinSnapshot({ actionId: 'core:happy' }).items[0]!
  const items = [{ ...item, slots: 2 }, { ...item, sourceKind: 'pack' as const, packId: 'other' },
    { ...item, reason: '停用' }, { ...item, name: '你好\n⟦1⟧' + '长'.repeat(30) }]
  const one = choices({ revision: 3, items }, pet)
  expect(one).toHaveLength(1)
  expect(one[0]?.description).toMatch(/^你好  1 长+$/u)
  expect(one[0]?.description).toHaveLength(24)
  expect(one[0]?.key).not.toEqual(choices({ revision: 4, items }, pet)[0]?.key)
})

it('preflights 2D and 3D bindings and never silently aliases a missing clip to another body', async () => {
  const pet = { ...defaults().pets[0]!, packId: 'cat' }
  const option = choices(builtinSnapshot(), pet).find(item => item.prop === 'star')!
  plan.mockResolvedValueOnce({ catalogRevision: option.revision, candidates: [{}], resolvedAction: 'core:playing' })
  const star = await resolveDirection(option, pet)
  expect(star.sequence.beats[0]).toMatchObject({ action: 'core:playing', prop: { kind: 'star' } })
  expect(plan).toHaveBeenCalledWith('cat', 'core:playing', { petId: pet.id, sourceId: 'builtin' })
  function model(action: string, index: number) {
    return { catalogRevision: option.revision, candidates: [], model: { animations: [{ duration: 1 }] },
      modelBinding: { packId: 'cat', slots: [{ action, clips: [{ index, cut: {} }] }] } }
  }
  plan.mockResolvedValueOnce(model('core:playing', 0))
  await expect(resolveDirection(option, pet)).resolves.toMatchObject({ sequence: { actionId: 'core:playing' } })
  plan.mockResolvedValueOnce({ ...model('core:playing', 0), catalogRevision: option.revision + 1 })
  await expect(resolveDirection(option, pet)).rejects.toThrow('缺少')
  plan.mockResolvedValueOnce(model('core:idle', 0))
  await expect(resolveDirection(option, pet)).rejects.toThrow('缺少')
  plan.mockResolvedValueOnce(model('core:playing', 1))
  await expect(resolveDirection(option, pet)).rejects.toThrow('缺少')
})

it('keeps anchor-only frames ordered relative to displayed UTF-16 boundaries and stops on preemption', () => {
  const play = vi.fn()
  const turn = replyStream(2, false, play, vi.fn())
  const frame = (seq: number, text: string, anchors: number[][] = []) =>
    JSON.stringify({ seq, text, anchors })
  turn.append(frame(1, '', [[0, 0]]))
  turn.visible(0)
  expect(play).not.toHaveBeenCalled()
  turn.append(frame(2, '🌙'))
  turn.visible(2)
  expect(play.mock.calls).toEqual([[0]])
  turn.append(frame(3, '', [[2, 1]]))
  turn.append(frame(3, '', [[2, 1]]))
  expect(play.mock.calls).toEqual([[0], [1]])
  turn.append(frame(4, '新'))
  turn.append(frame(5, '', [[3, 0]]))
  turn.visible(2)
  turn.finish()
  turn.visible(3)
  expect(play.mock.calls).toEqual([[0], [1]])
})
