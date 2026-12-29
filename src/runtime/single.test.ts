import { expect, it, vi } from 'vitest'
import type { CatalogItem } from '../appearance/catalog'
import { defaults } from '../profiles/model'
import { beatAt, permitted, prepareSingle, reference, validProp, validReference } from './single'

const pet = defaults().pets[0]!
const atom: CatalogItem = {
  sourceId: 'tea.day', sourceKind: 'pack', name: '茶杯', actionId: 'tea:cup', version: 3,
  tags: [], entries: ['shortcut', 'rule'], slots: 1, broadcast: false, kind: 'atom',
  atom: { id: 'tea:cup', name: '茶杯', entries: ['shortcut', 'rule'], tags: [],
    markers: [], durationMs: 1000, fallback: 'core:happy' },
}

it('keeps stable source IDs and separates explicit single-pet entry points', () => {
  expect(validReference(reference(atom))).toBe(true)
  for (const key of ['tea:cup', '../tea:cup', 'pack/./tea:cup', 'pack/tea:UP', 'p./tea:cup', 'x'.repeat(65) + '/tea:cup']) {
    expect(validReference(key)).toBe(false)
  }
  expect(permitted(atom, 'rule')).toBe(true)
  expect(permitted({ ...atom, slots: 2 }, 'rule')).toBe(false)
  expect(permitted({ ...atom, reason: '停用' }, 'rule')).toBe(false)
  expect(permitted({ ...atom, entries: ['demo'] }, 'shortcut')).toBe(false)
  expect(permitted({ ...atom, kind: 'rule' }, 'shortcut')).toBe(false)
  expect(permitted({ ...atom, atom: { ...atom.atom!, requiredSlots: 2 } }, 'shortcut')).toBe(false)
})

it('requires permission to substitute and reports the actual target for deduplication', async () => {
  await expect(prepareSingle(atom, pet, 'shortcut')).rejects.toThrow('缺少')
  const result = await prepareSingle(atom, pet, 'rule', true)
  expect(result).toMatchObject({ substitute: true, actionId: 'core:happy', duration: 1000 })
  expect(beatAt(result, 999)).toEqual({ at: 0, next: 1000, action: 'core:happy' })
  expect(beatAt(result, 1000)).toBeUndefined()
  await expect(prepareSingle(atom, pet, 'rule', false, async () => 'core:idle')).rejects.toThrow('缺少')
})

it('resolves repeated tracks once, follows the default branch and never runs a host action', async () => {
  const composite: CatalogItem = {
    ...atom, kind: 'composite', atom: undefined, actionId: 'tea:pause',
    composite: { id: 'tea:pause', name: '茶歇', slots: 1, tags: [], entries: ['shortcut'], segments: [
      { id: 'a', startMs: 0, durationMs: 400, steps: [
        { id: 'p', slot: 0, atMs: 0, durationMs: 400, kind: 'body', action: 'tea:cup' },
      ], next: [{ id: 'b', when: 'near' }, { id: 'c' }] },
      { id: 'b', startMs: 400, durationMs: 600, steps: [
        { id: 'h', slot: 0, atMs: 0, durationMs: 300, kind: 'host' },
      ] },
      { id: 'c', startMs: 400, durationMs: 600, steps: [
        { id: 'q', slot: 0, atMs: 100, durationMs: 500, kind: 'body', action: 'tea:cup' },
        { id: 'm', slot: 0, atMs: 200, durationMs: 300, kind: 'dialogue', text: '好喝' },
      ] },
    ] },
  }
  const resolve = vi.fn(async () => 'tea:cup' as const)
  const sequence = await prepareSingle(composite, pet, 'shortcut', false, resolve)
  expect(resolve).toHaveBeenCalledExactlyOnceWith(pet, 'tea.day', 'tea:cup')
  expect(beatAt(sequence, 410)?.action).toBe('core:idle')
  expect(beatAt(sequence, 605)).toMatchObject({ message: '好喝', action: 'tea:cup', next: 900 })
  expect(beatAt(sequence, 910)?.message).toBeUndefined()
  composite.composite!.segments[0]!.next = [{ id: 'b' }]
  await expect(prepareSingle(composite, pet, 'shortcut', false, resolve)).rejects.toThrow('舞台')
})

it('keeps a held cookie on its own interval and safely skips unsupported optional props', async () => {
  const item: CatalogItem = {
    ...atom, atom: undefined, kind: 'composite', actionId: 'tea:snack',
    composite: { id: 'tea:snack', name: '午后点心', tags: [], entries: ['shortcut'], slots: 1,
      segments: [{ id: 'bite', startMs: 0, durationMs: 1000, steps: [
        { id: 'pose', kind: 'body', slot: 0, action: 'core:happy', atMs: 0, durationMs: 1000 },
        { id: 'cookie', kind: 'prop', slot: 0, atMs: 550, durationMs: 300 },
        { id: 'unknown', kind: 'prop', optional: true, slot: 0, atMs: 0, durationMs: 600 },
      ] }] },
  }
  const sequence = await prepareSingle(item, pet, 'shortcut')
  expect(beatAt(sequence, 100)?.prop).toBeUndefined()
  expect(beatAt(sequence, 550)?.prop).toEqual({ kind: 'cookie', at: 550, duration: 300 })
  expect(beatAt(sequence, 850)?.prop).toBeUndefined()
  const steps = item.composite!.segments[0]!.steps
  steps.unshift({ id: 'paper', kind: 'prop', prop: 'plane', slot: 0, optional: true, atMs: 0, durationMs: 800 })
  const priority = await prepareSingle(item, pet, 'shortcut')
  expect(beatAt(priority, 100)?.prop).toBeUndefined()
  expect(beatAt(priority, 650)?.prop?.kind).toBe('cookie')
  steps[0]!.optional = false
  await expect(prepareSingle(item, pet, 'shortcut')).rejects.toThrow('道具时间重叠')
  expect(validProp({ kind: 'unknown', at: 0, duration: 200 })).toBe(false)
  expect(validProp({ kind: 'star', at: 0, duration: 61000 })).toBe(false)
})
