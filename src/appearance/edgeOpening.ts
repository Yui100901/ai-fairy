import { sampleFrame, stripRange } from './atomic'
import { getFrame } from './frame'
import { resolveAction, type Candidate, type Plan } from './pack'
import type { RenderContext } from './renderer'
import { readStrip } from './strips'

export interface EdgeOpening {
  plan: Plan
  take(): ImageBitmap | undefined
}

// Prepare only the next strip of this one visible player. Never publish a
// speculative paint, reuse a frame's hit proof, or change the playback clock.
export function prepareEdgeOpening(ctx: RenderContext, source: Plan, asset: Candidate) {
  const { packId, atomic } = ctx
  const match = atomic?.action.match(/^interaction:edge-(peek|show)-(left|right)$/)
  if (!ctx.prepareEdge || !packId || !atomic?.petId || atomic.sourceId !== 'builtin' || !match ||
      source.model || source.reason || source.catalogRevision === undefined ||
      source.requestedAction !== atomic.action || source.resolvedAction !== atomic.action ||
      asset.kind !== 'strip' || source.candidates.length !== 1) return

  const returning = match[1] === 'show'
  if (returning) {
    // A reveal that will itself need another strip already occupies the
    // active + next strip budget. Leave its eventual idle to normal loading.
    if (asset.cut?.mode !== 'once') return
    const { first, last } = stripRange(asset)
    if (Math.floor(first / asset.perStrip) !== Math.floor(last / asset.perStrip)) return
  } else if (asset.frameCount !== 1) return
  const action = returning ? 'idle' : 'interaction:edge-show-' + match[2]
  function published() {
    const frame = getFrame(ctx.canvas)
    const cue = frame?.interaction
    return ctx.current() && !frame?.placeholder && frame?.flat?.catalogRevision === source.catalogRevision &&
      !!cue && !cue.reason && cue.request === source.requestedAction && cue.selected === cue.request
  }
  if (!published()) return

  const start = performance.now()
  let live = true
  let ready: EdgeOpening | undefined
  // The deadline only bounds preparation. A completed strip may be used
  // after a long rest, but only while this exact held drawing is current.
  const current = () => live && performance.now() - start < 400 && published()
  async function prepare(pack: string) {
    const plan = await resolveAction(pack, action, returning ? undefined : { petId: atomic?.petId, sourceId: 'builtin' })
    if (!current() || plan.model || plan.reason || plan.resolvedAction !== action || plan.candidates.length !== 1) return
    if (returning ? plan.requestedAction || plan.catalogRevision !== undefined :
      plan.requestedAction !== action || plan.catalogRevision !== source.catalogRevision) return
    const next = plan.candidates[0]!
    if (next.kind !== 'strip' || next.frameCount < 2) return
    const index = Math.floor(sampleFrame(next, 0) / next.perStrip)
    const strip = await readStrip(pack, next, index, current, plan.catalogRevision)
    if (!strip) return
    if (!current()) { strip.bitmap.close(); return }
    let bitmap: ImageBitmap | undefined = strip.bitmap
    ready = { plan, take() { const result = bitmap; bitmap = undefined; return result } }
  }
  // A failed read must not replace the still valid pose. Normal playback
  // resolves again on a miss and owns the usual fallback and notices.
  void prepare(packId).catch(() => { /* Optional read only. */ })
  return {
    claim(next: string) {
      if (next !== action || !published()) return
      const result = ready
      ready = undefined
      return result
    },
    dispose() {
      live = false
      ready?.take()?.close()
      ready = undefined
    },
  }
}
