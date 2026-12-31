import { expect, it, vi } from 'vitest'
import { invoke, isTauri } from '@tauri-apps/api/core'
import { validateActionLibrary } from '../../appearance/actionProtocol'
import { readLibrary, type CatalogItem } from '../../appearance/catalog'
import { project } from '../../play/projection'
import { rehearsal, sample } from '../../play/score'
import { defaults } from '../../profiles/model'
import { prepareSingle } from '../../runtime/single'
import { addAtom, addGroup, addRule, blankDocument, copyDocument, definitions,
  getBinding, removeAction, setBinding, simulation } from './builder'
import { tryRules } from './ruleTrial'

vi.mock('@tauri-apps/api/core', async importOriginal => ({
  ...await importOriginal<typeof import('@tauri-apps/api/core')>(),
  isTauri:vi.fn(()=>false), invoke:vi.fn(),
}))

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

it('keeps the cookie on stage and plays the same snack through both single-pet entries', async () => {
  const { library } = blankDocument('picnic')
  const bite = addAtom(library, true)
  const snack = addGroup(library, 'snack', bite.id)
  const rule = addRule(library, snack.id)
  const item: CatalogItem = {
    ...snack, kind: 'composite', composite: snack, actionId: rule.action,
    sourceId: library.id, sourceKind: 'studio', version: 1, broadcast: false,
  }
  const projection = await project(library, snack.id, [{ variants: { [bite.id]: 1 }, contacts: [] }])
  const stage = rehearsal({ ...snack, segments: projection.segments }, [new Map([[bite.id, bite.id]])])
  expect(sample(stage, 400)).toMatchObject({ prop: { id: 'cookie' }, roles: [{ message: '好香呀！' }] })
  const pet = defaults().pets[0]!
  for (const entry of ['shortcut', 'rule'] as const) {
    const plan = await prepareSingle(item, pet, entry, false, async () => bite.id)
    expect(plan).toMatchObject({ actionId: snack.id, duration: stage.duration, substitute: false,
      beats: [{ at: 0, action: bite.id, message: '好香呀！', prop: { kind: 'cookie', at: 0, duration: 1200 } }] })
  }
  const prop = snack.segments[0]!.steps.find(s => s.kind === 'prop')!
  prop.optional = false
  const required = await prepareSingle(item, pet, 'rule', false, async () => bite.id)
  expect(required.beats[0]?.prop?.kind).toBe('cookie')
  // Unowned props are handoffs between actors and still require a stage.
  delete prop.slot
  await expect(prepareSingle(item, pet, 'rule', false, async () => bite.id)).rejects.toThrow('舞台能力')
  const duo = addGroup(library, 'duet', bite.id)
  expect(duo.segments[0]!.steps.filter(s => s.kind === 'prop').every(s => !s.optional)).toBe(true)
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

it('keeps the draft intact without running a browser-side rule selector', async () => {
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
  expect(await tryRules(library,input)).toBeUndefined()
  expect(library).toEqual(before)
})

it('previews the exact rule inputs and renders the native priority order without sharing the draft', async () => {
  const {library}=blankDocument('tea')
  const target=addAtom(library,true)
  const disabled=addRule(library,target.id)
  disabled.name='private title'
  disabled.weight=0
  const preferred=addRule(library,target.id)
  preferred.condition='near'
  preferred.priority=3
  const input={event:'pet.idle',elapsed:30_000,sinceLast:60_000,near:true,familiar:false,alone:true,busy:false}
  vi.mocked(isTauri).mockReturnValueOnce(true)
  vi.mocked(invoke).mockResolvedValueOnce([{order:1,reason:''},{order:0,reason:'权重为零'}])
  const rows=await tryRules(library,input)
  expect(invoke).toHaveBeenCalledExactlyOnceWith('preview_action_rules',{
    rules:[
      expect.objectContaining({action:target.id,weight:0}),
      expect.objectContaining({action:target.id,condition:'near',priority:3}),
    ],
    input,
  })
  expect(JSON.stringify(vi.mocked(invoke).mock.calls)).not.toContain(disabled.name)
  expect(rows).toEqual([{order:1,reason:'',rule:preferred},{order:0,reason:'权重为零',rule:disabled}])
})
