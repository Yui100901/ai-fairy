import { expect, it } from 'vitest'
import { actionNames, type Action } from '../appearance/actions'
import { autoView, modelClip, type ModelInfo, type ModelSettings } from '../appearance/model3d'
import { mappingError, setMapping } from './modelMappings'

const model: ModelInfo = {
  assetId: 0, view: autoView, type: 'glb', expressions: [],
  clips: { idle: 0, touched: 1, happy: 2 },
  animations: ['Breathe', 'Hop', 'Hop', ''].map((name, i) => ({ name, duration: i + 1 })),
}

it('maps all standard actions by validated index independently of title and owner', () => {
  const original: ModelSettings = { packId: 'a', view: { ...autoView, yaw: 32 } }
  let next = original
  const keys = Object.keys(actionNames) as Action[]
  expect(keys).toHaveLength(15)
  for (const action of keys) next = setMapping('a', next, action, 3)!
  expect(mappingError('a', model, next)).toBeUndefined()
  expect(original.clips).toBeUndefined()
  expect(modelClip(model, 'touched', original.clips)).toBe(1)
  for (const action of keys) expect(modelClip(model, action, next.clips)).toBe(3)
  expect(setMapping('a', next)).toEqual(original)
  expect(setMapping('b', next)).toBeUndefined()
  expect(setMapping('b', next, 'idle', 0)).toEqual({ packId: 'b', clips: { idle: 0 } })
})

it('distinguishes clearing a slot from following its author, and falls back to related, idle, then still', () => {
  const cleared = setMapping('a', undefined, 'touched', null)!
  expect(modelClip(model, 'touched', cleared.clips)).toBe(2)
  const idle = setMapping('a', cleared, 'happy', null)!
  expect(modelClip(model, 'touched', idle.clips)).toBe(0)
  const still = setMapping('a', idle, 'idle', null)!
  expect(modelClip(model, 'touched', still.clips)).toBeUndefined()
  expect(setMapping('a', cleared, 'touched')).toBeUndefined()
  expect(modelClip(model, 'touched')).toBe(1)
})

it('requires explicit repair for stale bindings or a different model, even when indices coincide', () => {
  const settings = setMapping('a', undefined, 'touched', 3)
  expect(mappingError('b', model, settings)).toMatch(/更换/)
  expect(mappingError('a', { ...model, animations: [] }, settings)).toMatch(/摸头.*失效/)
  expect(mappingError('a', model, setMapping('a', settings, 'idle', -1))).toMatch(/待机.*失效/)
  expect(mappingError('a', model, setMapping('a', settings))).toBeUndefined()
})
