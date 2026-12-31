import { readPng } from './png'
import { animationClock } from './diagnostics'
import { canvasFrame, hitThreshold, type RenderFrame } from './frame'
import { inverse, poseLayers, project, swing, tiltAround, type JointState, type Transform } from './layers'
import type { LiftInput, Rig } from './pack'

interface Texture {
  bitmap: ImageBitmap
  alpha: Uint8ClampedArray
}
interface Entry { promise: Promise<Texture>; refs: number }
const shared = new Map<string, Entry>()

async function texture(packId: string, assetId: number, revision: number | undefined, current: () => boolean) {
  const bitmap = await readPng(packId, assetId, revision, current)
  if (!bitmap) throw Error('图层已释放')
  try {
    if (!bitmap.width || !bitmap.height || bitmap.width > 384 || bitmap.height > 384) throw Error()
    const canvas = document.createElement('canvas')
    canvas.width = bitmap.width
    canvas.height = bitmap.height
    const ctx = canvas.getContext('2d')!
    ctx.drawImage(bitmap, 0, 0)
    const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height)
    const alpha = new Uint8ClampedArray(canvas.width * canvas.height)
    for (let i = 0; i < alpha.length; i++) alpha[i] = data[i * 4 + 3]!
    return { bitmap, alpha }
  } catch (error) {
    bitmap.close()
    throw error
  }
}

// Concurrent players share decoded stills only. The last lease also owns
// cleanup of a decode that finishes after a hide, outfit change or re-grab.
function borrow(packId: string, rig: Rig, revision?: number) {
  const ids = new Set(rig.parts.flatMap(p => [p.asset, ...Object.values(p.expressions ?? {})]))
  const leases = [...ids].map(id => {
    const key = JSON.stringify([packId, revision, id])
    let entry = shared.get(key)
    if (!entry) {
      entry = { promise: texture(packId, id, revision, () => shared.get(key) === entry), refs: 0 }
      shared.set(key, entry)
    }
    entry.refs++
    return { key, entry, id }
  })
  let live = true
  return {
    ready: Promise.all(leases.map(async ({ id, entry }) => [id, await entry.promise] as const)),
    release() {
      if (!live) return
      live = false
      for (const { key, entry } of leases) {
        if (--entry.refs) continue
        shared.delete(key)
        void entry.promise.then(value => value.bitmap.close(), () => {})
      }
    },
  }
}

function transformed(ctx: CanvasRenderingContext2D, t: Transform, image: HTMLCanvasElement | ImageBitmap,
  edge: number, rect = { x: 0, y: 0, width: 1, height: 1 }) {
  ctx.save()
  try {
    ctx.setTransform(t.c, t.s, -t.s, t.c, t.x * edge, t.y * edge)
    ctx.drawImage(image, rect.x * edge, rect.y * edge, rect.width * edge, rect.height * edge)
  } finally { ctx.restore() }
}

interface Round {
  round: number
  packId?: string
  revision?: number
  phase: LiftInput['phase']
  rig?: Rig
  leases?: ReturnType<typeof borrow>
  textures?: Map<number, Texture>
  joints: Map<string, JointState>
  time?: number
}

export function createLiftRenderer(canvas: HTMLCanvasElement, publish: (output: RenderFrame) => void) {
  let source: RenderFrame | undefined
  let lift: LiftInput | undefined
  let session: Round | undefined
  let snapshot: HTMLCanvasElement | undefined
  let tick: number | undefined
  let clock: (() => void) | undefined

  function cancel() {
    if (tick !== undefined) cancelAnimationFrame(tick)
    tick = undefined
    clock?.()
    clock = undefined
  }
  function end() {
    cancel()
    session?.leases?.release()
    session = undefined
    snapshot = undefined
    lift = undefined
  }
  function request() {
    if (!source || !lift || tick !== undefined) return
    clock ??= animationClock(canvas)
    tick = requestAnimationFrame(() => {
      tick = undefined
      if (source && session && lift) publish(paint(source, session, lift))
      if (tick === undefined) cancel()
    })
  }
  function load(state: Round, rig: Rig) {
    if (!state.packId || state.rig) return
    state.rig = rig
    const leases = state.leases = borrow(state.packId, rig, state.revision)
    void leases.ready.then(rows => {
      if (session !== state) return
      state.textures = new Map(rows)
      request()
    }, leases.release)
  }
  function composed(frame: RenderFrame, ctx: CanvasRenderingContext2D) {
    return { ...frame, ...canvasFrame(canvas, ctx, 1, frame.regions) }
  }
  function layered(frame: RenderFrame, ctx: CanvasRenderingContext2D, state: Round, input: LiftInput,
    rig: Rig, textures: Map<number, Texture>, tilt: number) {
    const now = performance.now()
    const seconds = (now - (state.time ?? now)) / 1000
    state.time = now
    const angles = new Map<string, number>()
    for (const part of rig.parts) {
      const held = input.hotspot && part.grips?.includes(input.hotspot)
      const target = held && part.parent ? 0 : tilt * (part.parent ? .7 : 1)
      const current = swing(state.joints.get(part.id) ?? { angle: 0, velocity: 0 }, target, part.limit, seconds)
      if (current.velocity || current.angle !== Math.max(-part.limit, Math.min(part.limit, target))) request()
      state.joints.set(part.id, current)
      angles.set(part.id, current.angle)
    }
    const pose = poseLayers(rig, input, angles, state.phase)
    ctx.clearRect(0, 0, canvas.width, canvas.height)
    for (const { t, asset } of pose.layers) transformed(ctx, t, textures.get(asset)!.bitmap, canvas.width, pose.rect)
    const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height)
    // A fully transparent or out-of-bounds rig must not erase the pet.
    let found = false
    for (let i = 3; i < pixels.data.length; i += 4) if (pixels.data[i]! >= hitThreshold) { found = true; break }
    if (!found) throw Error()
    const output = composed(frame, ctx)
    output.mask = () => pixels
    // Walk the visible layers in reverse paint order. A sleeve in front
    // of a bag, or a hole in the bag, must not activate its grip.
    function visible(u: number, v: number) {
      for (let index = pose.layers.length - 1; index >= 0; index--) {
        const layer = pose.layers[index]!
        const { bitmap, alpha } = textures.get(layer.asset)!
        const local = inverse(layer.t, { x: u, y: v })
        const { x, y } = pose.fromCanvas(local)
        if (x < 0 || x >= 1 || y < 0 || y >= 1 ||
          alpha[Math.floor(y * bitmap.height) * bitmap.width + Math.floor(x * bitmap.width)]! < hitThreshold) continue
        return { part: layer.part, point: pose.fromCanvas(project(layer.rest, local)) }
      }
    }
    output.localAt = (u, v) => visible(u, v)?.point ?? pose.fromCanvas({ x: u, y: v })
    output.hotspotAt = (u, v) => {
      // The old grab constrains the pose only. A new grab must resolve
      // against this frame, including its current cut and final opacity.
      const pick = frame.flat?.gripAt
      if (!pick || !(u >= 0 && u < 1 && v >= 0 && v < 1)) return
      const pixel = Math.floor(v * pixels.height) * pixels.width + Math.floor(u * pixels.width)
      if (pixels.data[pixel * 4 + 3]! < hitThreshold) return
      const hit = visible(u, v)
      if (hit?.part.grips?.length) return pick(hit.part.grips, hit.point.x, hit.point.y)
    }
    return output
  }
  function paint(frame: RenderFrame, state: Round, input: LiftInput): RenderFrame {
    const ctx = canvas.getContext('2d')
    if (!ctx || !snapshot) return frame
    const tilt = Number.isFinite(input.tilt) ? Math.max(-35, Math.min(35, input.tilt)) : 0
    const rig = frame.flat?.layers
    if (rig && rig.actions.includes(input.phase)) {
      load(state, rig)
      if (state.textures) {
        try { return layered(frame, ctx, state, input, rig, state.textures, tilt) }
        catch {
          state.textures = undefined
          state.leases?.release()
          cancel()
        }
      }
    }
    const transform = tiltAround(input.grip, tilt)
    ctx.clearRect(0, 0, canvas.width, canvas.height)
    try {
      transformed(ctx, transform, snapshot, canvas.width)
    } catch {
      ctx.drawImage(snapshot, 0, 0)
      return frame
    }
    if (!tilt) return frame
    const output = composed(frame, ctx)
    output.localAt = (u, v) => {
      const { x, y } = inverse(transform, { x: u, y: v })
      return { x: (x - frame.rect.x) / frame.rect.width, y: (y - frame.rect.y) / frame.rect.height }
    }
    output.hotspotAt = (u, v) => {
      const { x, y } = inverse(transform, { x: u, y: v })
      return frame.hotspotAt?.(x, y)
    }
    return output
  }
  function draw(frame: RenderFrame, input?: LiftInput, packId?: string, fresh = false) {
    source = frame
    if (!frame.flat || frame.placeholder || !input) {
      if (!fresh && snapshot) {
        const ctx = canvas.getContext('2d')
        ctx?.clearRect(0, 0, canvas.width, canvas.height)
        ctx?.drawImage(snapshot, 0, 0)
      }
      end()
      return frame
    }
    if (session?.round !== input.round || session.packId !== packId || session.revision !== frame.flat.catalogRevision) {
      cancel()
      session?.leases?.release()
      session = { round: input.round, packId, revision: frame.flat.catalogRevision, phase: input.phase, joints: new Map() }
    }
    lift = input
    if (input.phase !== 'release') session.phase = input.phase
    if (!snapshot || fresh) {
      snapshot ??= document.createElement('canvas')
      snapshot.width = canvas.width
      snapshot.height = canvas.height
      try { frame.copyTo(snapshot) } catch { end(); return frame }
    }
    return paint(frame, session, input)
  }
  return {
    commit(frame: RenderFrame, input?: LiftInput, packId?: string) { return draw(frame, input, packId, true) },
    update(input?: LiftInput, packId?: string) {
      if (source && (input || lift) && (input?.phase !== lift?.phase || input?.round !== lift?.round ||
        input?.tilt !== lift?.tilt || input?.hotspot !== lift?.hotspot || input?.grip.x !== lift?.grip.x ||
        input?.grip.y !== lift?.grip.y)) publish(draw(source, input, packId))
    },
    invalidate(keepRound = false) {
      source = undefined
      snapshot = undefined
      cancel()
      if (!keepRound) end()
    },
  }
}
