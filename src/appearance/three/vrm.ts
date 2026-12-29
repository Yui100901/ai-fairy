import type { AnimationClip } from 'three'
import { MToonMaterial, VRM, VRMLoaderPlugin, VRMMetaLoaderPlugin, VRMHumanBoneName } from '@pixiv/three-vrm'
import type { GLTF, GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import type { Action, Gaze } from '../actions'

// This entire module is loaded only for a native-approved VRM. The native
// thumbnail is separate from scene textures. Do not create thumbnail URLs.
export function register(loader: GLTFLoader) {
  loader.register(parser => new VRMLoaderPlugin(parser, {
    metaPlugin: new VRMMetaLoaderPlugin(parser, { acceptV0Meta: false, needThumbnailImage: false }),
  }))
}

const expression: Partial<Record<Action, string>> = {
  happy: 'happy', touched: 'happy', playing: 'happy', done: 'happy', restored: 'happy',
  tired: 'relaxed', sleep: 'blink', low: 'sad', empty: 'sad', talking: 'aa', listening: 'surprised',
}

export function avatar(gltf: GLTF) {
  const vrm = gltf.userData.vrm
  if (!(vrm instanceof VRM) || vrm.meta.metaVersion !== '1') {
    throw new Error('模型缺少可用的 VRM 1.0 人形骨骼或授权信息。')
  }
  const { humanoid, lookAt, expressionManager, springBoneManager, nodeConstraintManager } = vrm
  const materials = (vrm.materials ?? []).filter((m): m is MToonMaterial => m instanceof MToonMaterial)
  const head = humanoid.getNormalizedBoneNode('head')
  // VRM 1.0 faces +Z, toward the camera. Lower the arms from the T-pose
  // using the actual forearm direction instead of guessing a left/right sign.
  for (const side of ['left', 'right'] as const) {
    const upper = humanoid.getNormalizedBoneNode(`${side}UpperArm`)
    const lower = humanoid.getNormalizedBoneNode(`${side}LowerArm`)
    if (upper && lower && Math.abs(lower.position.x) > 1e-8) {
      upper.rotation.z = -Math.sign(lower.position.x) * 1.08
    }
  }
  humanoid.update()
  let moving = false
  let protectedGaze = false
  const guarded = ['head', 'neck', 'leftEye', 'rightEye'] as const
  const nodes = guarded.map(name => humanoid.getRawBoneNode(name)).filter(node => !!node)
  return {
    // A spring chain alone does not justify a permanent redraw loop.
    animated: materials.some(m => m.uvAnimationScrollXSpeedFactor !== 0 ||
      m.uvAnimationScrollYSpeedFactor !== 0 || m.uvAnimationRotationSpeedFactor !== 0),
    bone(name: string) {
      const key = Object.values(VRMHumanBoneName).find(value => value === name)
      return key ? humanoid.getRawBoneNode(key) ?? undefined : undefined
    },
    protect(clip?: AnimationClip) {
      const next = !!clip?.tracks.some(track => nodes.some(node =>
        track.name.startsWith(node.name + '.') || track.name.startsWith(node.uuid + '.')))
      if (next && !protectedGaze && lookAt) { lookAt.yaw = lookAt.pitch = 0; lookAt.update(0) }
      protectedGaze = next
    },
    clear() {
      if (lookAt) { lookAt.yaw = lookAt.pitch = 0; lookAt.update(0) }
      expressionManager?.resetValues()
      expressionManager?.update()
      protectedGaze = false
    },
    pose(action: Action, clip: boolean, gaze?: Gaze, requestedExpression?: string) {
      // Embedded glTF clips animate raw nodes. Do not copy a normalized
      // pose over their transforms every frame.
      if (!clip) {
        if (head) {
          // A small head turn also reads on rigs without eye bones. Never
          // overwrite a raw animation's head transform to achieve it.
          head.rotation.x = action === 'sleep' || action === 'tired' ? .18 : (gaze?.y ?? 0) * .07
          head.rotation.y = (gaze?.x ?? 0) * .11
          head.rotation.z = action === 'touched' || action === 'listening' ? .12 : 0
        }
        humanoid.update()
      }
      if (expressionManager) {
        expressionManager.resetValues()
        const name = requestedExpression ?? expression[action]
        if (name && expressionManager.getExpression(name)) expressionManager.setValue(name, 1)
      }
      if (lookAt && !protectedGaze) {
        lookAt.yaw = action === 'thinking' ? 12 : (gaze?.x ?? 0) * 24
        lookAt.pitch = action === 'thinking' ? 8 : action === 'sleep' ? -10 : (gaze?.y ?? 0) * 16
        lookAt.update(0)
      }
      expressionManager?.update()
    },
    advance(delta: number, physics: boolean) {
      nodeConstraintManager?.update()
      // VRM.update() always steps springs, even when physics is disabled.
      // Advance only the enabled components, using the host's bounded clock.
      if (springBoneManager && physics && delta > 0) {
        if (!moving) springBoneManager.reset()
        springBoneManager.update(Math.min(delta, .1))
        moving = true
      } else moving = false
      for (const material of materials) material.update(delta)
    },
  }
}
