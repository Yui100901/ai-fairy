import { sampleModel } from '../atomic'
import { expect, it } from 'vitest'
import {
  autoView, modelChoices, modelContact, modelRange, selectModelTake,
  type ModelBinding, type ModelCut, type ModelInfo, type ModelSample,
} from '../model3d'
import { loadGlb } from './load'
import { resources, stage } from './stage'
import { triangle } from './tests/triangle'

const model: ModelInfo = {
  type: 'glb', assetId: 0, clips: {}, expressions: [], view: autoView,
  animations: [{ name: '', duration: 1 }, { name: '', duration: 1 }],
}
const clip: ModelCut = {
  index: 0, weight: 1, cut: {
    inMs: 100, outMs: 900, mode: 'hold', markers: [{ id: 'catch', atMs: 450, node: 'triangle' }],
  },
}
const requestedAction = 'relay:catch'
const modelBinding: ModelBinding = {
  packId: 'p', revision: 'revision-a', slots: [
    { action: requestedAction, clips: [clip] },
    { action: 'core:happy', clips: [{ ...clip, index: 1 }] },
    { action: 'core:idle', clips: [clip] },
  ],
}
const plan = { model, modelBinding, requestedAction }

it('uses only the current installation, respects zero/null and never promotes a fallback marker', () => {
  const left = selectModelTake(plan, 'p', undefined, new Map())!
  expect(left.clip?.index).toBe(0)
  expect(modelContact(left, requestedAction, 'catch')).toBe('triangle')
  expect(modelContact(left, requestedAction, 'other')).toBeUndefined()
  const reserved = { ...left, clip: { ...clip, cut: { ...clip.cut,
    markers: [{ id: 'catch', atMs: 450, node: 'bone:hips' }] } } }
  expect(modelContact(reserved, requestedAction, 'catch')).toBe('node:bone:hips')
  expect(sampleModel(model, clip, { elapsedMs: 1250 })).toBe(900)
  expect(sampleModel(model, { ...clip, cut: { ...clip.cut, mode: 'loop' } },
    { elapsedMs: 1250 })).toBe(550)
  expect(selectModelTake(plan, 'p', { packId: 'p', previewClip: 0 }, new Map())).toBeUndefined()
  expect(() => selectModelTake(plan, 'replacement', undefined, new Map())).toThrow('更换')
  const stale = { ...modelBinding, slots: [
    { action: requestedAction, clips: [{ ...clip, index: 128 }] }, ...modelBinding.slots.slice(1),
  ] }
  const right = selectModelTake({ ...plan, modelBinding: stale }, 'p', undefined, new Map())!
  expect(right.clip?.index).toBe(1)
  expect(right.reason).toContain('core:happy')
  expect(modelContact(right, requestedAction, 'catch')).toBeUndefined()
  const pet = (happy: number | null) => modelChoices(model, stale, { packId: 'p', clips: { happy } })!
  expect(pet(0).clips[0]!.index).toBe(0)
  expect(pet(null).action).toBe('core:idle')
  expect(modelChoices({ ...model, animations: [] }, stale)).toBeUndefined()
  expect(modelRange(model, { ...clip, cut: { ...clip.cut, outMs: 1001 } })).toBeUndefined()
})

it('samples a real GLB by absolute time with no drift across seeks, repeat rounds or neighbouring actors', async () => {
  const bytes = triangle()
  const a = await loadGlb(bytes), b = await loadGlb(bytes)
  const one = stage(a.gltf, model), two = stage(b.gltf, model)
  const take = selectModelTake(plan, 'p', undefined, new Map())!
  const at = (ms: number): ModelSample => ({
    elapsedMs: ms - 800, timing: { durationMs: 1000, markers: [{ id: 'catch', atMs: 400 }] },
  })
  try {
    one.update('idle', undefined, false, take)
    two.update('idle', undefined, false, take)
    expect(sampleModel(model, clip, at(1200))).toBe(450)
    one.seek(at(1200))
    const x = () => a.gltf.scene.children[0]!.position.x
    expect(x()).toBeCloseTo(.225)
    const original = one.project('triangle')
    expect(original).toBeDefined()
    expect(two.project('triangle')).not.toEqual(original)
    for (const t of [800, 820, 975, 1000, 1200]) two.seek(at(t))
    expect(two.project('triangle')).toEqual(original)
    one.advance(2)
    expect(x()).toBeCloseTo(.225)
    one.seek(at(4000))
    expect(x()).toBeCloseTo(.45)
    one.seek(at(1200))
    expect(one.project('triangle')).toEqual(original)
    one.update('idle', undefined, false, { ...take })
    expect(x()).toBeCloseTo(.05)
    expect(two.project('triangle')).toEqual(original)
    expect(one.project('bone:head')).toBeUndefined()
  } finally {
    one.dispose(); two.dispose()
    expect(one.project('triangle')).toBeUndefined()
    for (const asset of [a, b]) { resources(asset.gltf).dispose(); asset.close() }
  }
})

it('does not invent a unique contact when GLTFLoader renames a duplicate', async () => {
  const { gltf, close } = await loadGlb(triangle(undefined, {
    nodes: [{ name: 'hand', mesh: 0 }, { name: 'hand' }], scenes: [{ nodes: [0, 1] }],
  }))
  const subject = stage(gltf, model)
  subject.update('idle')
  expect(subject.project('hand')).toBeUndefined()
  subject.dispose()
  resources(gltf).dispose()
  close()
})
