import { autoView, type ModelInfo } from '../../model3d'
import { openScene, type Scene } from '../index'
import { triangle } from './triangle'

// Browser-only evidence for the synthetic M01/M02 samples. Keep the pixels
// local and report only counts. Do not use this helper to open user files.
export function frame(scene: Scene, edge: number, seconds: number) {
  const copy = document.createElement('canvas')
  copy.width = copy.height = edge
  const ctx = copy.getContext('2d')!
  ctx.drawImage(scene.draw(edge, seconds), 0, 0)
  const pixels = ctx.getImageData(0, 0, edge, edge).data
  const visible = new Uint8Array(edge * edge)
  let count = 0
  for (let i = 0; i < visible.length; i++) {
    if (pixels[4 * i + 3]! < 24) continue
    visible[i] = 1
    count++
  }
  if (!count || visible[0] || visible.at(-1)) throw new Error('预期为透明背景下的可见网格')
  return { count, changed: (other: Uint8Array) => visible.reduce((n, v, i) => n + Number(v !== other[i]), 0), visible }
}

export async function glbFrames(still: ArrayBuffer, animated: ArrayBuffer) {
  const info: ModelInfo = {
    assetId: 0, type: 'glb', view: autoView, clips: {}, animations: [], expressions: [],
  }
  const lost: string[] = []
  const onLost = (message: string) => lost.push(message)
  const a = await openScene(still, info, onLost)
  try {
    const front = frame(a, 160, 0)
    a.update('idle', { packId: 'test', view: { ...autoView, yaw: 75 } })
    const side = frame(a, 160, 0)
    const b = await openScene(animated, {
      ...info, clips: { touched: 1 }, animations: [{ name: 'Breathe', duration: 2 }, { name: 'Hop', duration: 1 }],
    }, onLost)
    try {
      b.update('touched')
      const start = frame(b, 160, 0)
      const hop = frame(b, 160, .5)
      const unchanged = frame(a, 160, .5)
      const larger = frame(a, 320, 0)
      if (lost.length || !b.animated || a.animated || unchanged.changed(side.visible)
        || !front.changed(side.visible) || !hop.changed(start.visible)) throw new Error('渲染对照失败')
      return {
        front: front.count, side: side.count, rotated: front.changed(side.visible), scaled: larger.count,
        start: start.count, hop: hop.count, moved: hop.changed(start.visible),
        independent: unchanged.changed(side.visible),
      }
    } finally {
      b.dispose()
    }
  } finally {
    a.dispose()
  }
}

export async function textureFrame() {
  const patch = document.createElement('canvas')
  patch.width = patch.height = 2
  const ctx = patch.getContext('2d')!
  ctx.fillStyle = '#38c4cd'
  ctx.fillRect(0, 0, 2, 2)
  const png = await new Promise<Blob>((resolve, reject) =>
    patch.toBlob(blob => blob ? resolve(blob) : reject(new Error('无法生成 PNG'))))
  const bytes = triangle(new Uint8Array(await png.arrayBuffer()))
  const scene = await openScene(bytes, {
    type: 'glb', assetId: 0, clips: {}, view: autoView, expressions: [], animations: [{ name: 'Move', duration: 1 }],
  }, () => { throw new Error('上下文已丢失') })
  try {
    return { pixels: frame(scene, 160, 0).count, textures: scene.stats().textures }
  } finally {
    scene.dispose()
  }
}

// M03.vrm has a real morph binding on the head and no idle animation.
export async function vrmFrames(pilot: ArrayBuffer, still: ArrayBuffer) {
  const info: ModelInfo = {
    type: 'vrm', assetId: 0, view: autoView, clips: {}, expressions: ['happy'], animations: [],
  }
  const lost: string[] = []
  const onLost = (reason: string) => lost.push(reason)
  const first = await openScene(pilot, info, onLost)
  let a, happy, independent
  try {
    a = frame(first, 160, 0)
    const other = await openScene(pilot, info, onLost)
    try {
      first.update('happy')
      happy = frame(first, 160, .1)
      independent = frame(other, 160, .1)
      if (first.animated || other.animated || !happy.changed(a.visible)
        || independent.changed(a.visible)) throw new Error('VRM 双目标表情验证失败')
    } finally { other.dispose() }
  } finally { first.dispose() }
  const temporary = await openScene(still, { ...info, type: 'glb', expressions: [] }, onLost)
  try { frame(temporary, 160, 0) } finally { temporary.dispose() }
  const restored = await openScene(pilot, info, onLost)
  try {
    const after = frame(restored, 160, 0)
    if (lost.length || after.changed(a.visible)) throw new Error('VRM 恢复验证失败')
    return {
      neutral: a.count, happy: happy.count, changed: happy.changed(a.visible),
      independent: independent.changed(a.visible), restored: after.changed(a.visible),
      releasedContexts: first.stats().contexts,
    }
  } finally { restored.dispose() }
}
