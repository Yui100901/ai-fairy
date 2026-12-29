import { describe, expect, it } from 'vitest'
import { actionNames } from './actions'
import { autoView, displayOrder, modelClip, playbackClip, type ModelInfo, type ModelSettings } from './model3d'
import schema from '../../docs/appearance.schema.json'

const model: ModelInfo = {
  type: 'glb', assetId: 0, view: autoView, clips: {},
  animations: [{ name: '', duration: 2 }, { name: '', duration: 1 }], expressions: [],
}
const single = { model, candidates: [], posterAvailable: false }
const mixed = { ...single, candidates: [{}], posterAvailable: true }
const a: ModelSettings = { packId: 'same', mode: '2d' }
const b: ModelSettings = { packId: 'same', mode: '3d', lightweight: true }

describe('appearance v2 display contract', () => {
  it('keeps the authoring schema and the 15 action keys aligned', () => {
    expect(schema.properties.model.properties.clips.propertyNames.enum).toEqual(Object.keys(actionNames))
    expect(schema.properties.model.additionalProperties).toBe(false)
    expect(schema.properties.model.properties.type.enum).toEqual(['glb', 'vrm'])
  })

  it('an image cannot initialize 3D and an optional cover cannot displace either model format', () => {
    expect(displayOrder({ candidates: [{}], posterAvailable: false }, 'same', b)).toEqual(['2d', 'builtin'])
    expect(displayOrder(single, 'same', a)).toEqual(['3d', 'builtin'])
    expect(displayOrder({ ...single, preferred: '2d', model: { ...model, type: 'vrm' },
      posterAvailable: true }, 'same')).toEqual(['3d', 'poster', 'builtin'])
  })

  it('keeps independent choices across serialization and ignores settings for the wrong pack', () => {
    const profiles = JSON.parse(JSON.stringify([{ id: 'a', model: a }, { id: 'b', model: b }]))
    const authored = { ...mixed, preferred: '3d' as const }
    expect(displayOrder(mixed, 'same')[0]).toBe('2d')
    expect(displayOrder(authored, 'same')[0]).toBe('3d')
    expect(displayOrder(authored, 'same', profiles[0].model)[0]).toBe('2d')
    expect(displayOrder({ ...mixed, preferred: '2d' }, 'same', profiles[1].model)[0]).toBe('3d')
    expect(displayOrder(authored, 'other', profiles[0].model)[0]).toBe('3d')
  })

  it('exhausts one bounded fallback chain and retries only on a new request', () => {
    const settings = Object.freeze({ ...b })
    const remaining = displayOrder(mixed, 'same', settings)
    expect(remaining.shift()).toBe('3d')
    expect(remaining).toEqual(['2d', 'poster', 'builtin'])
    expect(displayOrder(mixed, 'same', settings)[0]).toBe('3d')
  })

  it('honours an explicit stop and reverts to standard fallbacks for unavailable audition indices', () => {
    const animated = { ...model, clips: { idle: 0, happy: 1 } }
    expect(playbackClip(animated, 'touched', { previewClip: 0 })).toEqual({ index: 0, audition: true })
    expect(playbackClip(animated, 'idle', { previewClip: null })).toEqual({ index: undefined, audition: true })
    for (const previewClip of [undefined, -1, .5, 2, NaN]) {
      expect(playbackClip(animated, 'touched', { previewClip })).toEqual({ index: 1, audition: false })
    }
    expect(playbackClip(animated, 'touched', { previewClip: 5, clips: { touched: 0 } }))
      .toEqual({ index: 0, audition: false })
  })

  it('resolves a valid override, related action, idle or static pose, never an unrelated index', () => {
    const animated = { ...model, clips: { idle: 0, happy: 1 } }
    expect(modelClip(animated, 'touched')).toBe(1)
    expect(modelClip(animated, 'touched', { touched: 0 })).toBe(0)
    expect(modelClip(animated, 'moving', { moving: 2 })).toBe(0)
    expect(modelClip({ ...animated, animations: [] }, 'touched')).toBeUndefined()
  })
})
