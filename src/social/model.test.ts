import { it, expect } from 'vitest'
import { bodyBox, contactPoint, currentAbility, abilityFor, type Config } from './model'
import type { RenderFrame } from '../appearance/frame'
import { defaults } from '../profiles/model'
const frame = { rect: { x: .25, y: .125, width: .5, height: .75 }, regions: [] } as unknown as RenderFrame
const pet = defaults().pets[0]!
const anchor = { ...abilityFor(pet), x: .25, y: .5, mass: 1 }

it('projects a mirrored local attachment into content and excludes transparent margins', () => {
  expect(contactPoint(frame, anchor)).toEqual({ x: .375, y: .5 })
  expect(contactPoint(frame, { ...anchor, mirror: true })).toEqual({ x: .625, y: .5 })
  expect(bodyBox({ ...frame, regions: [{ id: 'body', x: 0, y: .5, width: .5, height: .5 }] }, 200, 20, 10))
    .toEqual([70, 110, 50, 75])
  expect(contactPoint(frame, { ...anchor, x: -1 })).toBeUndefined()
})
it('never substitutes a planar anchor for a missing node or a changed look', () => {
  const model = { ...frame, project: (node: string) => node === 'leaf' ? { x: .2, y: .6 } : undefined }
  expect(contactPoint(model, anchor)).toBeUndefined()
  expect(contactPoint(model, { ...anchor, node: 'leaf' })).toEqual({ x: .2, y: .6 })
  expect(contactPoint(frame, { ...anchor, node: 'leaf' })).toBeUndefined()
  const config = { abilities: { [pet.id]: anchor } } as Config
  expect(currentAbility(config, { ...pet, scale: .75 }).mass).toBe(1)
  expect(currentAbility(config, { ...pet, packId: 'new' }).mass).toBe(0)
})
