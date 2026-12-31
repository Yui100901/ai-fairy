import { expect, it, vi } from 'vitest'
import { MToonMaterial, type VRM } from '@pixiv/three-vrm'
import { autoView, type ModelInfo } from '../model3d'
import { loadGlb } from './load'
import { resources, stage } from './stage'
import { triangle } from './tests/triangle'

const model: ModelInfo = {
  type: 'vrm', assetId: 0, view: autoView, clips: {}, expressions: ['happy'], animations: [],
}

// Minimal VRM 1.0 hierarchy over an in-memory mesh, with optional expression,
// gaze, spring and MToon components. No user model or renderer stub.
function pilot(optional: boolean, animateHead = false) {
  const nodes: { name: string; translation: number[]; children?: number[]; mesh?: number }[] = [
    { name: 'hips', translation: [0, 1, 0], children: [1, 3, 9] },
    { name: 'spine', translation: [0, .3, 0], children: [2, 6, 12] },
    { name: 'head', translation: [0, .4, 0], mesh: 0 },
  ]
  for (const side of ['left', 'right']) {
    const direction = side === 'left' ? 1 : -1
    const n = nodes.length
    nodes.push(
      { name: side + 'UpperLeg', translation: [direction * .1, -.2, 0], children: [n + 1] },
      { name: side + 'LowerLeg', translation: [0, -.35, 0], children: [n + 2] },
      { name: side + 'Foot', translation: [0, -.35, .1] },
      { name: side + 'UpperArm', translation: [direction * .2, .1, 0], children: [n + 4] },
      { name: side + 'LowerArm', translation: [direction * .25, 0, 0], children: [n + 5] },
      { name: side + 'Hand', translation: [direction * .25, 0, 0] },
    )
  }
  const humanBones = Object.fromEntries(nodes.map(({ name }, node) => [name, { node }]))
  const extensions = {
    VRMC_vrm: {
      specVersion: '1.0', humanoid: { humanBones },
      meta: { name: 'Pilot', authors: ['Fixture'], licenseUrl: 'https://vrm.dev/licenses/1.0/', allowRedistribution: false },
      expressions: optional ? { preset: { happy: { morphTargetBinds: [{ node: 2, index: 0, weight: 1 }] } } } : undefined,
      lookAt: optional ? { type: 'bone' } : undefined,
    },
    VRMC_springBone: optional ? { specVersion: '1.0', springs: [{ joints: [{ node: 6 }, { node: 7 }] }] } : undefined,
  }
  return triangle(undefined, {
    nodes, animations: animateHead ? [{
      name: 'head', samplers: [{ input: 1, output: 2 }],
      channels: [{ sampler: 0, target: { node: 2, path: 'translation' } }],
    }] : [], extensions,
    extensionsUsed: optional ? ['VRMC_vrm', 'VRMC_springBone', 'VRMC_materials_mtoon'] : ['VRMC_vrm'],
    materials: optional ? [{ extensions: { VRMC_materials_mtoon: { specVersion: '1.0' } } }] : undefined,
    meshes: [{ primitives: [{
      attributes: { POSITION: 0 }, material: optional ? 0 : undefined, targets: optional ? [{ POSITION: 0 }] : undefined,
    }] }],
  })
}

async function fixture(bytes: ArrayBuffer) {
  const { gltf, close, avatar } = await loadGlb(bytes, undefined, 'vrm')
  const scene = stage(gltf, model, avatar)
  const vrm: VRM = gltf.userData.vrm
  const assets = resources(gltf)
  return { scene, vrm, dispose() { scene.dispose(); assets.dispose(); close() } }
}

it('prefers the verified raw VRM head over its node alias and moves the hit surface with the clip', async () => {
  const { gltf, avatar, close } = await loadGlb(pilot(true, true), undefined, 'vrm')
  const scene = stage(gltf, { ...model, animations: [{ name: 'head', duration: 1 }] }, avatar)
  try {
    scene.update('idle', { packId: 'vrm', view: { ...autoView, zoom: .5 } }, false, {
      action: 'core:idle', revision: 'vrm',
      clip: { index: 0, weight: 1, cut: { mode: 'hold', markers: [] } },
    })
    const picker = scene.spatial!
    const candidates = picker.suggest()
    expect(picker.resolve('node:head')?.target).toBe('bone:head')
    expect(picker.resolve('bone:leftFoot')?.surface).toBe(false)
    expect(picker.resolve('bone:tail')).toBeUndefined()
    for (const elapsedMs of [0, 875]) {
      scene.seek({ elapsedMs })
      const center = scene.project('bone:head')!
      expect(picker.guide('bone:head').center?.x).toBeCloseTo(center.x)
      expect(picker.pick(center.x, center.y, candidates)?.zone).toMatchObject({ partId: 'head', target: 'bone:head' })
    }
  } finally {
    scene.dispose()
    resources(gltf).dispose()
    close()
  }
})

it('samples a real VRM bone, protects its head animation and clears transient expressions', async () => {
  const { gltf, close, avatar } = await loadGlb(pilot(true, true), undefined, 'vrm')
  const scene = stage(gltf, { ...model, animations: [{ name: 'head', duration: 1 }] }, avatar)
  const vrm: VRM = gltf.userData.vrm
  const head = vrm.humanoid.getRawBoneNode('head')!
  try {
    scene.update('idle', { packId: 'vrm', view: { ...autoView, zoom: .5 } }, false, {
      action: 'test:expression', revision: 'vrm',
      clip: { index: 0, weight: 1, cut: { mode: 'hold', markers: [] } },
    })
    scene.seek({ elapsedMs: 450, expression: 'happy', gaze: { x: 1, y: 1 } })
    expect(head.position.x).toBeCloseTo(.225)
    expect(vrm.lookAt?.yaw).toBe(0)
    expect(scene.project('bone:head')).toBeDefined()
    expect(scene.project('bone:tail')).toBeUndefined()
    expect(vrm.expressionManager?.getValue('happy')).toBe(1)
    scene.seek({ elapsedMs: 500, expression: 'unavailable' })
    expect(head.position.x).toBeCloseTo(.25)
    expect(vrm.expressionManager?.getValue('happy')).toBe(0)
    scene.seek({ elapsedMs: 0, expression: 'happy' })
  } finally {
    scene.dispose()
    expect(vrm.expressionManager?.getValue('happy')).toBe(0)
    resources(gltf).dispose()
    close()
  }
})

it('rejects a mismatched or legacy model instead of discarding its usage conditions', async () => {
  await expect(loadGlb(triangle(undefined, { extensions: { VRM: {} } }), undefined, 'vrm')).rejects.toThrow('0.x')
  await expect(loadGlb(triangle(), undefined, 'vrm')).rejects.toThrow('1.0')
  await expect(loadGlb(pilot(false))).rejects.toThrow('VRM')
})

it('keeps the humanoid and rights without a poster, clips or other optional capabilities', async () => {
  const { scene, vrm, dispose } = await fixture(pilot(false))
  try {
    expect(vrm.meta).toMatchObject({ metaVersion: '1', name: 'Pilot', authors: ['Fixture'], allowRedistribution: false })
    expect(vrm.humanoid.getRawBoneNode('leftUpperArm')?.rotation.z).toBeCloseTo(-1.08)
    expect(vrm.humanoid.getRawBoneNode('rightUpperArm')?.rotation.z).toBeCloseTo(1.08)
    scene.update('listening')
    scene.advance(.05)
    expect(vrm.humanoid.getRawBoneNode('head')?.rotation.z).toBeCloseTo(.12)
    scene.update('idle')
    expect(vrm.humanoid.getRawBoneNode('head')?.rotation.z).toBeCloseTo(0)
    expect(scene.animated).toBe(false)
  } finally { dispose() }
})

it('isolates two instances and only advances physics when a frame allows it', async () => {
  const bytes = pilot(true)
  const a = await fixture(bytes)
  const b = await fixture(bytes)
  try {
    const springs = vi.spyOn(a.vrm.springBoneManager!, 'update')
    expect(a.vrm.materials?.some(m => m instanceof MToonMaterial)).toBe(true)
    a.scene.update('happy')
    b.scene.update('thinking')
    expect(a.vrm.expressionManager?.getValue('happy')).toBe(1)
    expect(b.vrm.expressionManager?.getValue('happy')).toBe(0)
    expect(b.vrm.lookAt?.yaw).toBe(12)
    expect(a.vrm.lookAt?.yaw).toBe(0)
    a.scene.advance(.05, false)
    a.scene.update('idle', undefined, true)
    a.scene.advance(.1, true)
    expect(a.vrm.expressionManager?.getValue('happy')).toBe(0)
    expect(springs).not.toHaveBeenCalled()
    a.scene.update('touched', undefined, false)
    a.scene.advance(.05, true)
    expect(springs).toHaveBeenCalledExactlyOnceWith(.05)
    expect(a.vrm.expressionManager?.getValue('happy')).toBe(1)
    expect(b.vrm.expressionManager?.getValue('happy')).toBe(0)
  } finally { a.dispose(); b.dispose() }
})

it('tracks a local idle gaze, resets it and leaves auditions, rest and other pets alone', async () => {
  const a = await fixture(pilot(true))
  const b = await fixture(pilot(true))
  const direction = { x: .5, y: -.5 }
  try {
    a.scene.update('idle')
    b.scene.update('idle')
    a.scene.advance(.1, true, direction)
    expect(a.vrm.lookAt?.yaw).toBe(12)
    expect(a.vrm.lookAt?.pitch).toBe(-8)
    expect(b.vrm.lookAt?.yaw).toBe(0)
    expect(a.vrm.humanoid.getRawBoneNode('head')?.rotation.y).toBeCloseTo(.055)
    a.scene.advance(.1)
    expect(a.vrm.lookAt?.yaw).toBe(0)
    expect(a.vrm.humanoid.getRawBoneNode('head')?.rotation.y).toBeCloseTo(0)
    a.scene.update('sleep')
    a.scene.advance(.1, true, direction)
    expect(a.vrm.lookAt?.pitch).toBe(-10)
    a.scene.update('idle', { packId: 'p', previewClip: null })
    a.scene.advance(.1, false, direction)
    expect(a.vrm.lookAt?.yaw).toBe(0)
    a.scene.update('idle', undefined, true)
    a.scene.advance(.1, false, direction)
    expect(a.vrm.lookAt?.pitch).toBe(0)
  } finally { a.dispose(); b.dispose() }
})
