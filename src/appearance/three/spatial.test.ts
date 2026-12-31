import {
  Bone, DataTexture, DoubleSide, Float32BufferAttribute, Group, Mesh, MeshBasicMaterial,
  OrthographicCamera, PlaneGeometry, Skeleton, SkinnedMesh, Uint16BufferAttribute,
} from 'three'
import type { GLTF } from 'three/addons/loaders/GLTFLoader.js'
import { expect, it, vi } from 'vitest'
import { autoView, type ModelInfo } from '../model3d'
import { validSpatialZones, type SpatialVolume, type SpatialZone } from '../spatial'
import { loadGlb } from './load'
import { spatialScene } from './spatial'
import { resources, stage } from './stage'
import { triangle } from './tests/triangle'

const model: ModelInfo = { type: 'glb', assetId: 0, view: autoView, clips: {}, animations: [], expressions: [] }

function zone(target: string, priority = 10, volume?: SpatialVolume): SpatialZone {
  return { target, id: 'zone-' + priority, partId: 'tail', base: 'body', priority, volume, accepts: ['touch'] }
}

function plane(name: string, z = 0) {
  const mesh = new Mesh(new PlaneGeometry(1.6, 1.6), new MeshBasicMaterial({ side: DoubleSide }))
  mesh.name = name
  mesh.position.z = z
  return mesh
}

function setup(...nodes: Group['children']) {
  const scene = new Group().add(...nodes)
  const camera = new OrthographicCamera(-1, 1, 1, -1, .01, 100)
  camera.position.z = 10
  const spatial = spatialScene({ scene } as GLTF, camera, () => false)
  return { spatial, scene, camera }
}

it('uses original glTF names, hierarchy and indices. Ambiguous and absent names do not bind', async () => {
  const { gltf, close } = await loadGlb(triangle(undefined, {
    nodes: [{ name: 'Left', children: [1, 2, 3, 4] }, { name: 'Ear', mesh: 0 },
      { name: 'Tail01', mesh: 0 }, { name: 'Tail01', mesh: 0 }, { name: 'Empty' }],
  }))
  const subject = stage(gltf, model)
  subject.update('idle')
  const picker = subject.spatial!
  try {
    expect(picker.resolve('node:Tail01')).toBeUndefined()
    expect(picker.resolve('node:Tail01_1')).toBeUndefined()
    expect(picker.resolve('node:Empty')?.surface).toBe(false)
    expect(picker.resolve('bone:head')).toBeUndefined()
    expect(picker.resolve('index:1')?.target).toBe('node:Ear')
    const choices = picker.suggest()
    expect(validSpatialZones(choices)).toBe(true)
    expect(choices.map(({ partId, target }) => [partId, target])).toEqual([
      ['ear-left', 'node:Ear'], ['tail', 'index:2'], ['tail', 'index:3'],
    ])
    expect(picker.pick(.5, .5, [])?.zone).toBeUndefined()
    expect(picker.pick(.5, .5, choices)?.zone?.partId).toBe('ear-left')
    expect(picker.pick(.5, .5, [zone('node:Tail01')])?.zone).toBeUndefined()
  } finally {
    subject.dispose()
    expect(subject.spatial).toBeUndefined()
    expect(picker.pick(.5, .5, [])).toBeUndefined()
    expect(picker.suggest()).toEqual([])
    resources(gltf).dispose()
    close()
  }
})

it('excludes occluded zones before priority, including a large hidden volume and an unbound surface', () => {
  const front = plane('Bag', .2)
  const body = plane('Body')
  const { spatial, scene } = setup(body, front)
  const zones = spatial.suggest()
  const bag = zones.find(binding => binding.partId === 'bag')!
  const torso = zones.find(binding => binding.partId === 'body')!
  expect(spatial.pick(.5, .5, [torso])?.zone).toBeUndefined()
  expect(spatial.pick(.5, .5, zones)?.zone).toBe(bag)
  scene.rotation.y = Math.PI
  expect(spatial.pick(.5, .5, zones)?.zone).toBe(torso)
  const oversized = { ...bag, volume: { shape: 'sphere', offset: [0, 0, 0], rotation: [0, 0, 0], size: [3, 3, 3] } } as SpatialZone
  expect(spatial.pick(.5, .5, [oversized, torso])?.zone).toBe(torso)
  scene.scale.x = -1
  body.visible = false
  expect(spatial.pick(.5, .5, zones)?.zone).toBe(bag)
  expect(spatial.pick(-.1, .5, zones)).toBeUndefined()
  expect(spatial.pick(.1, NaN, zones)).toBeUndefined()
  expect(spatial.pick(.98, .1, zones)).toBeUndefined()
})

it('skips transparent holes, clipped pixels, disabled materials and invisible parents', () => {
  const face = plane('Head')
  const mask = plane('Bag', .2)
  const parent = new Group().add(mask)
  const { spatial, camera } = setup(face, parent)
  const zones = spatial.suggest()
  const part = (u = .7) => spatial.pick(u, .5, zones)?.zone?.partId
  mask.material.map = new DataTexture(new Uint8Array([0, 0, 0, 255, 0, 0, 0, 0]), 2, 1)
  mask.material.alphaTest = .4
  expect(part(.3)).toBe('bag')
  expect(part()).toBe('head')
  mask.material.map.offset.x = .6
  expect(part(.3)).toBe('head')
  mask.material.map = null
  mask.material.alphaTest = 0
  mask.material.transparent = true
  mask.material.opacity = .05
  expect(part()).toBe('head')
  mask.material.opacity = .95
  expect(part()).toBe('bag')
  camera.near = 9.9
  expect(part()).toBe('head')
  camera.near = .01
  parent.visible = false
  expect(part()).toBe('head')
  parent.visible = true
  mask.material.visible = false
  expect(part()).toBe('head')
})

it('projects the same rotated local primitives it tests, including helpers and sheared parent scale', () => {
  const mesh = plane('Body')
  const helper = new Group()
  helper.name = 'Guide'
  helper.position.x = .1
  helper.scale.y = .5
  const { spatial } = setup(mesh, helper)
  const ellipsoid: SpatialVolume = { shape: 'ellipsoid', offset: [.1, 0, 0], rotation: [0, 0, 90], size: [.1, .3, .1] }
  const ellipse = zone('node:Guide', 20, ellipsoid)
  const body = zone('node:Body')
  const tied = { ...ellipse, id: 'tie' }
  const hit = (u: number, v: number) => spatial.pick(u, v, [body, ellipse, tied])
  expect(hit(.7, .5)?.zone).toBe(ellipse)
  expect(hit(.6, .55)?.zone).toBe(body)
  expect(hit(.6, .5)?.via).toBe('volume')
  const guide = spatial.guide(ellipse.target, ellipsoid, true)
  expect(guide.center?.x).toBeCloseTo(.6)
  expect(guide.outlines).toHaveLength(3)
  expect(guide.joints).toHaveLength(2)
  expect(Math.max(...guide.outlines.flat().map(p => p.x))).toBeCloseTo(.75)
  const capsule = zone('root', 30, { ...ellipsoid, shape: 'capsule', offset: [0, 0, 0] })
  expect(spatial.pick(.69, .5, [capsule])?.zone).toBe(capsule)
  expect(spatial.pick(.72, .5, [capsule])?.zone).toBeUndefined()
  expect(spatial.pick(.5, .6, [zone('root', 50, { ...ellipsoid, shape: 'sphere' })])?.zone).toBeUndefined()
  helper.position.x = -.4
  expect(hit(.7, .5)?.zone).toBe(body)
  expect(spatial.guide(ellipse.target, ellipsoid).center?.x).toBeCloseTo(.35)
})

function skin(bones: Bone[], indices: number[], offset = 0) {
  const geometry = new PlaneGeometry(.8, .8).translate(offset, 0, 0)
  geometry.setAttribute('skinIndex', new Uint16BufferAttribute(indices.flatMap(n => [n, 0, 0, 0]), 4))
  geometry.setAttribute('skinWeight', new Float32BufferAttribute(indices.flatMap(() => [1, 0, 0, 0]), 4))
  const mesh = new SkinnedMesh(geometry, new MeshBasicMaterial())
  mesh.bind(new Skeleton(bones))
  return mesh
}

it('samples barycentric skin weights and follows a hand animating outside its cached bounding sphere', () => {
  const hand = new Bone(), head = new Bone(), spare = new Bone()
  hand.name = 'J_Bip_L_Hand'
  head.name = 'Head'
  spare.name = 'Tail'
  const face = skin([head, hand, spare], [0, 1, 0, 1])
  const glove = skin([hand], [0, 0, 0, 0], -1.2)
  glove.geometry.translate(0, 0, .15)
  glove.computeBoundingSphere()
  const { spatial } = setup(face, glove, head, hand, spare)
  const sampled = vi.spyOn(glove, 'getVertexPosition')
  const zones = spatial.suggest()
  expect(spatial.resolve('node:Tail')?.surface).toBe(false)
  expect(zones.map(z => z.partId)).toEqual(['head', 'hand-left'])
  expect(sampled).not.toHaveBeenCalled()
  expect(spatial.pick(.38, .5, zones)?.zone?.partId).toBe('head')
  expect(spatial.pick(.63, .5, zones)?.zone?.partId).toBe('hand-left')
  hand.position.x = 1.2
  expect(spatial.pick(.38, .5, zones)).toMatchObject({ via: 'skin', target: 'node:J_Bip_L_Hand',
    zone: { partId: 'hand-left' } })
  expect(sampled).toHaveBeenCalledTimes(12)
  hand.position.x = 0
  expect(spatial.pick(.38, .5, zones)?.zone?.partId).toBe('head')
})

it('retains coverage on a displaced morph target with stale geometry bounds', () => {
  const mesh = plane('Ear.R')
  const position = mesh.geometry.getAttribute('position').clone()
  for (let i = 0; i < position.count; i++) position.setX(i, position.getX(i) + 1.5)
  mesh.geometry.computeBoundingBox()
  mesh.geometry.morphAttributes.position = [position]
  mesh.updateMorphTargets()
  const { spatial } = setup(mesh)
  const zones = spatial.suggest()
  expect(spatial.pick(.94, .5, zones)).toBeUndefined()
  mesh.morphTargetInfluences![0] = 1
  expect(spatial.pick(.94, .5, zones)?.zone?.partId).toBe('ear-right')
  expect(spatial.pick(.3, .5, zones)).toBeUndefined()
})
