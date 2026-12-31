import { expect, it } from 'vitest'
import type { Interactions, Part, PartRule } from '../../appearance/partBindings'
import { revisePart } from './partCatalogEditor'
import { feedbackOptions, groupMode, partCatalog, ruleError, sourceOf, tableError, withGroup } from './partRuleOptions'

const left: Part = { id: 'ribbon-left', name: '左发带', base: 'head', parent: 'ear-left', opposite: 'ribbon-right' }
const right: Part = { id: 'ribbon-right', name: '右发带', base: 'head', parent: 'ear-right', opposite: 'ribbon-left' }
const author: Interactions = { parts: [left, right] }
const rule: PartRule = { id: 'r1', partId: left.id, gesture: 'tap', line: '碰到发带了' }

it('preserves authored pairs, detaches both sides and restores author data without redundant overrides', () => {
  const edit = revisePart(author, {}, { creating: false, part: { ...left, name: '左侧发带' } })
  expect(edit.next?.parts).toEqual([{ ...left, name: '左侧发带' }])
  const detached = revisePart(author, edit.next!, { creating: false, part: { ...left, opposite: undefined } })
  expect(detached.next?.parts?.map(p => p.opposite)).toEqual([undefined, undefined])
  const reset = revisePart(author, detached.next!, { creating: false, part: left }, true)
  expect(reset.next).toEqual({})
  expect(right.opposite).toBe(left.id)
})

it('checks effective 2D, 3D and rule references before removing a local definition, while allowing restoration', () => {
  const part: Part = { id: 'ref', name: '发绳', base: 'head' }
  const remove = (author: Interactions, value: Interactions) =>
    revisePart(author, { parts: [part], ...value }, { part, creating: false }, true)
  const flat: Interactions = { zones: { top: 'ref' } }
  const model: Interactions = { spatial: [{ id: 'top', partId: 'ref', base: 'head', priority: 2,
    target: 'node:Hair', accepts: ['touch'] }] }
  expect(remove(flat, {}).error).toContain('区域绑定')
  expect(remove(flat, { zones: { top: 'crown' } }).next?.zones).toEqual({ top: 'crown' })
  expect(remove({}, model).error).toContain('区域绑定')
  expect(remove(model, { spatial: [] }).next).toEqual({ spatial: [] })
  expect(remove({ rules: [{ ...rule, partId: 'ref' }] }, {}).error).toContain('反馈规则')
  expect(remove({ parts: [{ ...part, name: '作者发绳' }] }, model).next).toEqual(model)
})

it('rejects registered IDs, accidental duplicates, invalid names, disjoint parents and cycles', () => {
  const create = (part: Part) => revisePart(author, {}, { part, creating: true })
  expect(create({ ...left, id: 'head' }).error).toContain('标准部位')
  expect(create(left).error).toContain('已经存在')
  const fresh = { ...left, id: 'new', opposite: undefined }
  expect(create({ ...fresh, name: ' ' }).error).toContain('名称')
  expect(create({ ...fresh, name: '🐇'.repeat(33) }).error).toContain('名称')
  expect(create({ ...fresh, parent: 'tail' }).error).toContain('父级')
  expect(create({ ...fresh, parent: 'ghost' }).error).toContain('父级')
  expect(create({ ...fresh, opposite: right.id }).error).toContain('已经配对')
  expect(create({ ...fresh, parent: left.id }).next).toBeDefined()
  const cycle = revisePart(author, { parts: [{ ...fresh, parent: left.id }] },
    { creating: false, part: { ...left, parent: fresh.id } })
  expect(cycle.error).toContain('循环')
  const many = { parts: Array.from({ length: 62 }, (_, i) => ({ ...fresh, id: 'item-' + i })) }
  expect(revisePart(author, many, { part: fresh, creating: true }).error).toContain('64')
})

it('previews current, inherited and disabled groups without picking a weighted response', () => {
  const pack = { ...author, rules: [{ ...rule, partId: 'head' }] }
  const parts = partCatalog(pack, {})
  expect(sourceOf(parts, pack, {}, left.id, 'tap').label).toContain('父级 头部')
  const local: Interactions = { rules: [{ ...rule, id: 'ear', partId: 'ear-left' }] }
  expect(sourceOf(parts, pack, local, left.id, 'tap').label).toContain('当前精灵 · 父级 左耳')
  const disabled: PartRule = { id: 'off', partId: left.id, gesture: 'tap', disabled: true }
  const next = withGroup(local, left.id, 'tap', [disabled])
  expect(groupMode(sourceOf(parts, pack, next, left.id, 'tap').rows)).toBe('disabled')
  expect(groupMode([{ ...disabled, stage: 'angry' }])).toBe('custom')
  const all = withGroup(next, left.id, 'tap', [rule, { ...rule, id: 'r2', priority: 255 }])
  expect(sourceOf(parts, pack, all, left.id, 'tap').rows.map(r => r.id)).toEqual(['r1', 'r2'])
  expect(withGroup(all, left.id, 'tap', [])).toEqual(local)
})

it('enforces merged rule limits and catches IDs hidden behind another overridden group', () => {
  const all = Array.from({ length: 128 }, (_, i) => ({ ...rule, id: 'id-' + i, partId: 'p-' + i }))
  expect(tableError({ rules: all }, {})).toBe('')
  expect(tableError({ rules: all }, { rules: [rule] })).toContain('128')
  expect(tableError({ rules: all }, { rules: [{ ...rule, partId: 'p-1', id: 'id-2' }] })).toContain('重复')
  expect(tableError({ rules: all }, { rules: [{ ...rule, partId: 'p-1', id: 'id-1' }] })).toBe('')
})

it('validates loaded actions, referenced speech, mutually exclusive text and integer limits', () => {
  const options = feedbackOptions([
    { id: 'core:idle', name: '重名' }, { id: 'core:fx', name: '未注册' },
    { id: 'custom:ear', name: '抖耳' }, { id: 'oops', name: 'bad' },
  ], [{ id: 'word', name: '短句' }])
  expect(options.moves.get('core:idle')).not.toBe('重名')
  expect(options.moves.has('core:fx')).toBe(false)
  expect(options.moves.has('oops')).toBe(false)
  const check = (patch: Partial<PartRule>) => ruleError({ ...rule, ...patch }, options)
  expect(check({ action: 'custom:ear', priority: 255, cooldownMs: 3600000, weight: 1000 })).toBe('')
  expect(check({ action: 'custom:gone' })).toContain('缺少动作')
  expect(check({ lineId: 'word' })).toContain('只能选择')
  expect(check({ line: undefined, lineId: 'word' })).toBe('')
  expect(check({ line: undefined, lineId: 'gone' })).toContain('缺少台词')
  expect(check({ line: undefined })).toContain('至少设置')
  expect(check({ line: '兔'.repeat(141) })).toContain('140')
  expect(check({ cooldownMs: 3600001 })).toContain('冷却')
  expect(check({ priority: 1.5 })).toContain('优先级')
  expect(check({ weight: 0 })).toContain('权重')
})
