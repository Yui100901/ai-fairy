import { readPng } from './png'
import { prepareEdgeOpening } from './edgeOpening'
import { singleFrameStrip } from './atomic'
import { getFrame } from './frame'
import { exactDuet } from './duetCatalog'
import { animationClock, loading, released } from './diagnostics'
import { displayOrder } from './model3d'
import { playModel } from './modelPlayer'
import { hotspotAt, validHotspots, validLayers, resolveAction, selectAsset, type Candidate, type Plan } from './pack'
import { paintFrame, type Adapter, type ModelUpdate, type Player, type RenderContext, type RenderNotice } from './renderer'
import { playStrips } from './strips'
import { playSound, playVideo } from './video'

// Only a native playback plan can supply an asset. Reuse the chosen ID across
// resizes, but get its metadata from the current plan, never a retired player.
function choose(ctx: RenderContext, plan: Plan) {
  const { selection } = ctx
  const candidate = ctx.candidate ?? selection.time?.index
  const asset = candidate === undefined
    ? plan.candidates.find(item => item.assetId === selection.selected?.assetId && item.variant === selection.selected.variant)
      ?? selectAsset(plan, selection.history, ctx.modelSettings?.mode ?? 'auto',
        selection.roll === undefined ? undefined : () => selection.roll!)
    : plan.candidates[candidate]
  if (!asset || !['still', 'strip', 'video'].includes(asset.kind)
    || !Number.isInteger(asset.assetId) || asset.assetId < 0) throw new Error('素材不可用')
  selection.selected = asset
  return asset
}

interface Still {
  media: string
  placeholder?: boolean
  selected?: 'poster' | 'core:idle'
  reason?: string
}

function painter(ctx: RenderContext, plan: Plan) {
  const { canvas, size, dpr } = ctx
  const edge = Math.max(1, Math.round(size * dpr))
  const layers = validLayers(plan.layers) ? plan.layers : undefined
  const zones = validHotspots(plan.hotspots) ? plan.hotspots : []
  // Legacy model fallback plans have no action identity. They can paint
  // the original flat media but may not claim a pose-specific hit.
  const action = !plan.resolvedAction ? undefined : plan.resolvedAction.includes(':') ? plan.resolvedAction :
    plan.resolvedAction.startsWith('duet-') ? plan.resolvedAction.replace('-', ':') : 'core:' + plan.resolvedAction
  return (bitmap: ImageBitmap | HTMLCanvasElement, frames = 1, frame = 0, force = false, fallback?: Still, absolute = frame) => {
    ctx.publish(() => {
      const output = paintFrame(canvas, edge, bitmap, frames, frame, plan.regions)
      output.flat = { layers, catalogRevision: plan.catalogRevision }
      const request = plan.requestedAction
      const selected = ctx.selection.selected
      // Posters, returned idle and alternate poses must not inherit a requested prop.
      const original = !!selected && !fallback?.selected && !fallback?.placeholder && !fallback?.reason &&
        selected.kind !== 'video' && (!fallback || selected.kind === 'still' || selected.frameCount === 1)
      const exact = original && action && !plan.reason && (request ? request === action :
        ctx.duet ? ctx.duet === plan.resolvedAction : ctx.action === plan.resolvedAction)
      if (exact && zones.length) {
        const rect = output.rect
        if (layers) output.flat.gripAt = (ids, x, y) =>
          hotspotAt(zones.filter(zone => ids.includes(zone.id) && zone.accepts.includes('grip')), x, y, action, absolute)
        output.hotspotAt = (u, v) => hotspotAt(zones, (u - rect.x) / rect.width, (v - rect.y) / rect.height, action, absolute)
      }
      const still = fallback?.media || (selected && singleFrameStrip(selected) ? '静态图' : undefined)
      if (still && exact && !ctx.selection.modelFailure) output.flat.stillAction = action
      const proof = plan.peekTouch
      if (proof && original && !ctx.selection.modelFailure && selected?.kind === 'still' && selected.frameCount === 1 &&
        selected.assetId === proof.assetId && action === 'core:idle' && absolute === 0 &&
        ctx.atomic?.petId === proof.petId && ctx.atomic.sourceId === 'builtin' && ctx.atomic.action === request &&
        validHotspots(proof.hotspots)) {
        output.flat.peekTouchAt = (x, y) => {
          // Resolve priority before testing eligibility. A prop or an unbound
          // mark in front must not expose another part behind it.
          const hit = hotspotAt(proof.hotspots, x, y, action, 0)
          if (!hit?.accepts.includes('touch') || !Object.hasOwn(proof.zones, hit.id)) return
          return { petId: proof.petId, revision: proof.revision, partId: proof.zones[hit.id]!,
            hotspot: { ...hit, accepts: ['touch'] } }
        }
      }
      if (request?.startsWith('interaction:')) {
        const media = still || (selected?.kind === 'video' ? '视频' : '精灵图')
        output.interaction = { request, selected: fallback?.selected ?? plan.resolvedAction, media,
          reason: fallback?.reason ?? plan.reason }
        if (original && selected && absolute === (selected.cut?.lastFrame ?? selected.frameCount - 1))
          output.interaction.final = true
        else if (request.startsWith('interaction:sleep-') && original && selected?.kind === 'strip')
          output.interaction.final = false
        if (!fallback && selected?.cut?.markers.length) {
          output.interaction.markers = selected.cut.markers
          if (exact && request.startsWith('interaction:edge-show-')) {
            const first = selected.cut.firstFrame ?? 0
            const last = selected.cut.lastFrame ?? selected.frameCount - 1
            if (last > first) output.flat.revealProgress = (absolute - first) / (last - first)
          }
        }
      }
      const substitute = plan.reason || (ctx.duet && ctx.duet !== plan.resolvedAction.replace(':', '-'))
      return { ...output, placeholder: fallback?.placeholder, fallback: still || (substitute ? plan.resolvedAction : undefined) }
    }, force)
  }
}

function play(ctx: RenderContext, packId: string, plan: Plan, asset: Candidate, modelFailure: string, opening?: () => ImageBitmap | undefined): Player {
  const { current, audioReady } = ctx
  let displayed: 'poster' | '2d' | undefined
  const notice: RenderNotice = (message, phase) => {
    const source = displayed === 'poster' ? '已使用静态封面。' : displayed === '2d' ? '已使用二维形象。' : ''
    const detail = [plan.reason, message].filter(Boolean).join(' ')
    // A progress update must not turn an existing fallback into success.
    if (phase && !modelFailure && !plan.reason) ctx.notice(message, phase)
    else ctx.notice(modelFailure ? modelFailure + source + detail : detail)
  }
  const { assetId, hasAudio } = asset
  const paint = painter(ctx, plan)
  let stopClock: (() => void) | undefined
  let stopMotion: (() => void) | undefined
  let stopAudio: (() => void) | undefined
  let ready = false
  let listening = false
  let sync: HTMLVideoElement | undefined
  let edge: ReturnType<typeof prepareEdgeOpening>

  // A video's asset still is its own poster. Other candidates expose a
  // normalized picture or first sprite frame through the same command.
  const stillIds = new Set<number | null>()
  // The native still for a shared sheet is frame zero, which can belong
  // to another actor's role. Prefer a neutral image if this cut starts later.
  if ((asset.kind !== 'video' || asset.hasPoster) && !asset.cut?.firstFrame) stillIds.add(assetId)
  if (plan.posterAvailable) stillIds.add(null)
  if (plan.idleStillId != null) stillIds.add(plan.idleStillId)

  async function still({ temporary = false, reason, idleId }: { temporary?: boolean; reason?: string; idleId?: number } = {}) {
    const returning = idleId !== undefined
    const ids = returning ? [idleId] : stillIds
    for (const id of ids) {
      if (!current()) break
      try {
        const bitmap = (!returning && id === assetId ? opening?.() : undefined)
          ?? await readPng(packId, id, plan.catalogRevision, current)
        if (!bitmap) break
        try {
          if (current()) {
            // A one-cell sheet is read via the native still command. Its
            // own frame carries spatial contacts, unlike a poster or idle.
            const original = !returning && id === assetId && asset.frameCount === 1 && singleFrameStrip(asset)
            const poster = id === null || (!returning && asset.kind === 'video' && id === assetId)
            const idle = returning || (!poster && id !== assetId)
            const reduced = ctx.reduced && (asset.kind === 'video' || asset.frameCount > 1)
            paint(bitmap, 1, 0, true, original ? undefined : {
              media: '静态图', placeholder: temporary, selected: poster ? 'poster' : idle ? 'core:idle' : undefined,
              reason: reason ?? (reduced ? '已开启减动' : poster || idle ? '当前动作素材不可用' : undefined),
            })
            displayed = poster ? 'poster' : '2d'
          }
          return true
        } finally {
          bitmap.close()
        }
      } catch { /* Try the next approved static source. */ }
    }
    return false
  }

  function changeAudio(enabled: boolean) {
    listening = enabled
    if (!current() || !ready) return
    stopAudio?.()
    stopAudio = undefined
    if (listening && hasAudio) {
      notice('正在加载音轨…')
      stopAudio = playSound({ packId, assetId, notice, audioReady }, sync)
    } else if (sync) {
      notice(hasAudio ? '透明视频正常，默认静音。' : '透明视频正常，此动作无音轨。', 'ready')
    } else {
      notice('')
    }
  }

  function beginAudio(video?: HTMLVideoElement) {
    if (ready || !current()) return
    ready = true
    if (ctx.prepareEdge) edge = prepareEdgeOpening(ctx, plan, asset)
    if (video || (asset.kind === 'strip' && asset.frameCount > 1 && !ctx.reduced && !ctx.track)) {
      stopClock = animationClock(ctx.canvas)
    }
    sync = video
    changeAudio(listening)
  }

  async function fallback(reason: string, initial?: boolean) {
    ready = false
    stopClock?.()
    stopAudio?.()
    stopAudio = undefined
    const shown = initial ?? await still({ reason })
    if (!current()) return
    // A video rejected before the first frame keeps the already drawn
    // poster. Confirm it as the final fallback without decoding it again.
    const frame = initial && getFrame(ctx.canvas)
    if (frame && frame.placeholder) ctx.publish(() => ({ ...frame, placeholder: false,
      interaction: frame.interaction && { ...frame.interaction, reason } }), true)
    if (shown) notice(reason + '已显示静态图。')
    else ctx.fail(reason + '已显示内置形象。')
  }

  function finished() {
    ready = false
    stopClock?.()
    stopAudio?.()
    stopAudio = undefined
    if (current() && ctx.localPose?.startsWith('touch:') && ctx.onPoseEnd && asset.cut?.mode === 'once') {
      // Re-enter a real idle plan with current hotspot geometry, never a
      // borrowed first-frame bitmap left on screen until the bubble expires.
      ctx.onPoseEnd()
      return
    }
    if (asset.cut?.mode === 'once' && plan.idleStillId != null) void still({ idleId: plan.idleStillId, reason: '动作播放完毕' })
  }

  async function start() {
    if (asset.kind === 'video') {
      const poster = await still({ temporary: !ctx.reduced })
      if (!current()) return
      if (ctx.reduced) return fallback('已开启减少动态效果。', poster)
      let started = false
      notice('正在检查视频首帧和透明背景…', 'loading')
      stopMotion = playVideo({
        packId, assetId, cut: asset.cut, ready: beginAudio, finished,
        fallback: reason => void fallback(reason, started ? undefined : poster),
        paint: frame => {
          paint(frame, 1, 0, !started)
          displayed = '2d'
          if (!started && modelFailure) notice('')
          started = true
        },
      })
    } else if (asset.kind === 'strip' && asset.frameCount > 1 && (!ctx.reduced || ctx.selection.time?.paused)) {
      let probe: HTMLCanvasElement | undefined
      stopMotion = playStrips(packId, asset, (bitmap, frames, frame, absolute) => {
        // Only a live, exact reveal can request a probe. A declined cell
        // never overwrites the canvas, issues a receipt or resets the clock.
        if (ready && plan.requestedAction?.startsWith('interaction:edge-show-')) {
          const shown = getFrame(ctx.canvas)
          if (shown?.interaction?.request === plan.requestedAction && shown.flat?.keepHand?.(() => {
            probe ??= document.createElement('canvas')
            const next = paintFrame(probe, ctx.canvas.width, bitmap, frames, frame, plan.regions)
            next.flat = { catalogRevision: plan.catalogRevision }
            next.interaction = shown.interaction
            return next
          })) return
        }
        paint(bitmap, frames, frame, false, undefined, absolute)
        displayed = '2d'
        beginAudio()
      }, () => void fallback('精灵图分片不可用。'), ctx.track, finished, ctx.selection.time, plan.catalogRevision, opening)
    } else if (await still()) {
      beginAudio()
    } else {
      ctx.fail('无法读取静态图，已显示内置形象。')
    }
  }
  void start().catch(() => ctx.fail('无法播放形象。'))
  return {
    listen: changeAudio,
    claimEdge: action => edge?.claim(action),
    dispose() {
      edge?.dispose()
      stopMotion?.()
      stopClock?.()
      stopAudio?.()
    },
  }
}

async function poster(ctx: RenderContext, packId: string, plan: Plan, reason: string, assetId: number | null = null) {
  try {
    const bitmap = await readPng(packId, assetId, plan.catalogRevision, ctx.current)
    if (!bitmap) return
    try {
      if (ctx.current()) {
        painter(ctx, plan)(bitmap, 1, 0, true, { media: '静态封面', selected: 'poster', reason: reason || plan.reason })
        ctx.notice(reason ? reason + '已使用静态封面。' : '')
      }
    } finally { bitmap.close() }
  } catch { ctx.fail(reason + '封面不可用，已显示内置形象。') }
}

export const packAdapter: Adapter = {
  capabilities: { hit: true, share: true, motion: true, audition: true },
  start(ctx) {
    loading(ctx.canvas)
    let player: Player | undefined
    let latest: ModelUpdate = ctx
    let listening = false
    async function load() {
      const { packId, action } = ctx
      if (!packId) throw new Error('未选择形象')
      let duet = !ctx.plan && ctx.duet ? await exactDuet(packId, ctx.duet, ctx.modelSettings, ctx.duetOwner) : undefined
      if (!ctx.current()) return
      const time = ctx.selection.time
      if (ctx.duet && time?.cut) {
        // A linked rehearsal may arrive after an outfit or layer change.
        // Never apply the old indices to a different clip or generic pose.
        const item = duet?.candidates[time.index ?? 0]
        if (!duet || displayOrder(duet, packId, ctx.modelSettings)[0] !== '2d' || item?.kind !== 'strip' ||
          time.cut.first < (item.cut?.firstFrame ?? 0) || time.cut.last > (item.cut?.lastFrame ?? item.frameCount - 1)) {
          duet = undefined
          ctx.selection.time = undefined
        }
      }
      const { atomic } = ctx
      const source = atomic ? { petId: atomic.petId, sourceId: atomic.sourceId } : undefined
      const prepared = atomic && ctx.tossImage?.match(packId, atomic.action, atomic.petId)
      const plan = ctx.plan ?? duet ?? prepared?.plan ?? ctx.edgeOpening?.plan ?? await resolveAction(packId, atomic?.action ?? action,
        ctx.localPose ? { ...source, localPose: ctx.localPose } : source)
      // A chat selector is a thumbnail, not a second animated preview of
      // every original. Never reserve a graphics context for these icons.
      if (ctx.thumbnail && plan.model) {
        if (!ctx.current()) return
        if (plan.posterAvailable) return poster(ctx, packId, plan, '')
        if (!plan.candidates.length) return ctx.fail('无封面，聊天头像显示内置图标。')
        const id = plan.idleStillId
        if (id == null) return ctx.fail('无静态头像，聊天头像显示内置图标。')
        return poster(ctx, packId, plan, '', id)
      }
      if (!ctx.current()) return
      const flat = async (reason = '') => {
        if (!ctx.current()) return
        ctx.dropModel?.()
        // A live scene can outlast its original action, size and screen.
        // Re-resolve the current static pose only if its request has changed.
        const currentPlan = !ctx.plan && !atomic && latest.action !== action ? await resolveAction(packId, latest.action) : plan
        if (!ctx.current()) return
        const visual = { ...ctx, ...latest }
        if (currentPlan.candidates.length) {
          if (reason) ctx.notice(reason)
          if (prepared?.asset) ctx.selection.selected = prepared.asset
          player = play(visual, packId, currentPlan, choose(ctx, currentPlan), reason, prepared?.take ?? ctx.edgeOpening?.take)
          player.listen?.(listening)
        } else if (currentPlan.posterAvailable) {
          void poster(visual, packId, currentPlan, reason + (currentPlan.reason ?? ''))
        } else ctx.fail(reason + (currentPlan.reason ?? '') + '已显示内置形象。')
      }
      if (plan.requestedAction && ctx.modelSettings?.mode === '2d') return flat()
      if (displayOrder(plan, packId, ctx.modelSettings)[0] === '3d') {
        // Wait until the owner is installed even if the pool rejects immediately.
        if (ctx.selection.modelFailure) return flat(ctx.selection.modelFailure)
        player = playModel(ctx, packId, plan, reason => {
          ctx.rejectModel(reason)
          queueMicrotask(() => {
            void flat(reason).catch(() => ctx.fail(reason + '已显示内置形象。'))
          })
        })
      } else return flat()
    }
    void load().catch(() => ctx.fail('本地形象无法显示，可重新导入或选择其他图片。'))
    return {
      update(next) {
        latest = next
        return player?.update?.(next) ?? false
      },
      claimEdge: action => player?.claimEdge?.(action),
      freezeModel: expire => player?.freezeModel?.(expire),
      gazeChanged() { player?.gazeChanged?.() },
      listen(value) {
        listening = value
        player?.listen?.(value)
      },
      dispose() {
        player?.dispose()
        released(ctx.canvas)
      },
    }
  },
}
