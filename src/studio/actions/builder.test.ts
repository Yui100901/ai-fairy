import { expect, it } from 'vitest'
import { validateActionLibrary } from '../../appearance/actionProtocol'
import { readLibrary } from '../../appearance/catalog'
import { addAtom, addGroup, addRule, blankDocument, copyDocument, definitions,
  getBinding, removeAction, setBinding, simulation } from './builder'
import { tryRules } from './ruleTrial'

it('expands both snack scripts, swaps cast positions, and simulates only the selected branch', () => {
  const doc = blankDocument('snacks')
  const { library } = doc
  const bite = addAtom(library, true)
  const solo = addGroup(library, 'snack', bite.id)
  const duo = addGroup(library, 'duet', bite.id, true)
  addRule(library, solo.id)
  expect(validateActionLibrary(library)).toEqual({ ok: true, value: library })
  expect(library.dependencies).toEqual([{ sourceId: 'builtin', major: 1, actions: ['core:playing'] }])
  expect(duo.segments[0]!.steps[0]!.slot).toBe(1)
  for (const near of [false, true]) {
    const draft = simulation(library, near)
    expect(validateActionLibrary(draft).ok).toBe(true)
    const path = draft.composites[1]!.segments
    expect(path.map(s => s.id)).toEqual(['start', near ? 'caught' : 'share'])
    expect(path[1]!.steps.at(-1)!.text).toBe(near ? '被发现啦！' : '一人一半！')
  }
  expect(duo.segments).toHaveLength(3)
})

it('renames without changing keys, clones references and keeps author bindings independent', async () => {
  const doc = blankDocument('tea')
  const bite = addAtom(doc.library, true)
  const snack = addGroup(doc.library, 'snack')
  const rule = addRule(doc.library, snack.id)
  setBinding(doc, 'first', bite.id, [{ asset: 'a0', firstFrame: 0, lastFrame: 23 }])
  setBinding(doc, 'second', bite.id, [{ clip: 0, inMs: 0, outMs: 900 }])
  setBinding(doc, 'third', bite.id, 'skip')
  snack.name = '一起喝茶'
  expect(rule.action).toBe(snack.id)
  const copy = copyDocument(doc, 'new-tea')
  expect(validateActionLibrary(copy.library).ok).toBe(true)
  expect(copy.library.rules[0]!.action).toBe('new-tea:snack')
  expect(copy.library.composites[0]!.segments[0]!.steps[0]!.action).toBe('new-tea:bite')
  expect(getBinding(copy, 'second', 'new-tea:bite')).toEqual([{ clip: 0, inMs: 0, outMs: 900 }])
  expect(getBinding(copy, 'third', 'new-tea:bite')).toBe('skip')
  setBinding(copy, 'third', 'new-tea:bite', null)
  expect(getBinding(copy, 'third', 'new-tea:bite')).toBeNull()
  removeAction(copy, 'new-tea:bite')
  expect(copy.bindings).toHaveLength(0)
  expect(doc.bindings).toHaveLength(3)
  expect(validateActionLibrary(copy.library).ok).toBe(false)
  const original = await readLibrary('builtin')
  const custom = copyDocument({ library: original, bindings: [] }, 'custom')
  expect(validateActionLibrary(custom.library).ok).toBe(true)
  expect(definitions(custom.library).every(item => item.id.startsWith('custom:'))).toBe(true)
  expect(custom.library.atoms[0]!.fallback).toBe('core:idle')
})

it('reports why competing rules would be excluded without changing the real library', () => {
  const { library } = blankDocument('tea')
  const target = addAtom(library, true)
  const first = addRule(library, target.id)
  first.condition = 'near'
  addRule(library, target.id)
  addRule(library, target.id).priority = 5
  addRule(library, target.id).weight = 0
  const before = structuredClone(library)
  const input = { event: 'pet.idle', elapsed: 90000, sinceLast: 90000,
    near: true, familiar: false, alone: true, busy: false }
  expect(tryRules(library, input).map(item => item.reason)).toEqual(['', '本次已选过同一目标', '权重为零', '优先级较低'])
  expect(tryRules(library, { ...input, near: false })[0]!.reason).toBe('条件未满足')
  expect(tryRules(library, { ...input, sinceLast: 89999 })[0]!.reason).toBe('仍在冷却')
  expect(tryRules({ ...library, hidden: [first.id] }, input)[0]!.reason).toBe('规则模板已隐藏')
  expect(library).toEqual(before)
})
