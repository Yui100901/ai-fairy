import { expect, it } from 'vitest'
import { validSpatialTarget, validSpatialZones, type SpatialZone } from './spatial'

const zone: SpatialZone = {
  id: 'ear1', partId: 'ear-left', target: 'node:左耳', base: 'head', priority: 80, accepts: ['touch', 'grip'],
  volume: { shape: 'capsule', offset: [0, 2, -3], rotation: [90, 0, -180], size: [.1, .2, .1] },
}

it('accepts bounded local bindings with stable semantic ids and unique author keys', () => {
  expect(validSpatialZones([])).toBe(true)
  expect(validSpatialZones([zone, { ...zone, id: 'second', target: 'root' }])).toBe(true)
  const limit = Array.from({ length: 64 }, (_, i) => ({ ...zone, id: 'zone-' + i }))
  expect(validSpatialZones(limit)).toBe(true)
  expect(validSpatialZones([...limit, zone])).toBe(false)
  expect(validSpatialZones([zone, zone])).toBe(false)
  expect(validSpatialZones(new Array(1))).toBe(false)
  for (const invalid of [
    { id: '' }, { partId: 'ai:script' }, { base: 'head2' }, { priority: .1 }, { priority: 256 },
    { accepts: [] }, { accepts: ['touch', 'touch'] }, { accepts: ['execute'] }, { url: 'untrusted' },
    { target: 'root', volume: undefined }, { volume: null }, { volume: { ...zone.volume, shape: 'mesh' } },
    { volume: { ...zone.volume, size: [1, 2] } }, { volume: { ...zone.volume, size: [1, 0, 3] } },
    { volume: { ...zone.volume, offset: [0, Infinity, 1] } }, { volume: { ...zone.volume, rotation: [-181, 0, 0] } },
    { volume: { ...zone.volume, size: [1e7, .1, .1] } }, { volume: { ...zone.volume, extra: true } },
  ]) expect(validSpatialZones([{ ...zone, ...invalid }])).toBe(false)
})

it('accepts only bounded bone, exact original name, glTF node index, or root references', () => {
  for (const value of ['bone:leftHand', 'root', 'node:耳 1', 'index:0', 'index:2047', 'node:' + '🦊'.repeat(96)]) {
    expect(validSpatialTarget(value)).toBe(true)
  }
  for (const value of ['hand', 'node:', 'node:手\t腕', 'node: ', 'node: 1', 'node:a ', 'bone:0', 'bone:left-Hand',
    'node:' + '🦊'.repeat(97), 'node:\ud800', 'node:ab\u0080', 'index:01', 'index:-1', 'index:2048', 'index:1e2']) {
    expect(validSpatialTarget(value)).toBe(false)
  }
})
