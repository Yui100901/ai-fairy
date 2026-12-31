import type { ActionId, Step } from '../appearance/actionProtocol'
import { exactStrip, sampleFrame, sampleModel, stripRange, type Timing } from '../appearance/atomic'
import {
  displayOrder, modelChoices, modelContact, type ModelInfo, type ModelSettings, type ModelTake,
} from '../appearance/model3d'
import { modelLimit } from '../appearance/modelBudget'
import { projectClipMarker } from '../appearance/modelTimeline'
import type { Candidate, Plan } from '../appearance/pack'
import type { Profile } from '../profiles/model'
import type { Score } from './score'

export interface Point { x: number; y: number }
export type Media = { kind: 'strip'; asset: Candidate; candidate: number }
  | { kind: 'glb' | 'vrm'; take: ModelTake; model: ModelInfo; candidate: number }
export interface Cue {
  stepId: string
  action: ActionId
  atMs: number
  timing: Timing
  media: Media
}
export interface Part {
  slot: number
  packId: string
  catalogRevision?: number
  settings?: ModelSettings
  cues: Cue[]
}
export interface Stop {
  slot: number
  cue: Cue
  marker: string
  atMs: number
}
export interface Flight {
  from: Stop
  to: Stop
  step: Step
}
export interface StagePlan {
  parts: Part[]
  flights: Flight[]
  props: Step[]
}

function available(media: Media, timing: Timing, action: ActionId, markers: string[], plan: Plan) {
  try {
    if (media.kind === 'strip') {
      const { first, last } = stripRange(media.asset)
      if (first === last || plan.resolvedAction !== action) return false
      sampleFrame(media.asset, 0, timing)
      return markers.every(id => exactStrip(plan, media.asset, id))
    }
    if (!media.take.clip || media.take.action !== action) return false
    sampleModel(media.model, media.take.clip, { elapsedMs: 0, timing })
    return markers.every(id => modelContact(media.take, action, id))
  } catch {
    return false
  }
}

function mediaFor(plan: Plan, part: Part, action: ActionId, timing: Timing, contacts: string[]): Media {
  const { model, modelBinding } = plan
  const mode = part.settings?.mode ?? displayOrder(plan, part.packId, part.settings)[0]
  const candidates: Media[] = []
  if (mode === '3d' && model && modelBinding?.packId === part.packId && modelBinding.revision) {
    const choices = modelChoices(model, modelBinding, part.settings)
    if (choices?.action === action) {
      for (const [candidate, clip] of choices.clips.entries()) {
        candidates.push({ kind: model.type, model, candidate, take: { action, revision: modelBinding.revision, clip } })
      }
    }
  } else if (mode === '2d') {
    for (const [candidate, asset] of plan.candidates.entries()) {
      if (asset.kind === 'strip') candidates.push({ kind: 'strip', asset, candidate })
    }
  }
  // Pick once from the authorized exact candidates. Validate every marker
  // again after trying an alternative; no video, poster or idle substitution.
  const result = candidates.find(item => available(item, timing, action, contacts, plan))
  if (result && plan.requestedAction === action) return result
  throw Error('第 ' + (part.slot + 1) + ' 只的 ' + action + ' 缺少可定位片段、标记或接点。')
}

function transferEnds(steps: Step[]) {
  const props = steps.filter(s => s.kind === 'prop').sort((a, b) => a.atMs - b.atMs)
  const flights: { step: Step; from: number; to: number }[] = []
  for (const [i, step] of props.entries()) {
    const before = props[i - 1], after = props[i + 1]
    if (before && before.atMs + before.durationMs > step.atMs) throw Error('道具轨道重叠，不能确定交接归属。')
    if (step.slot !== undefined) continue
    if (before?.slot === undefined || after?.slot === undefined || before.slot === after.slot
      || before.atMs + before.durationMs !== step.atMs || step.atMs + step.durationMs !== after.atMs) {
      throw Error('道具缺少相邻的交出者或接收者。')
    }
    flights.push({ step, from: before.slot, to: after.slot })
  }
  return flights
}

// Metadata only. The cast already reflects the director's slot assignment.
// A handoff requires a timing marker on both body tracks at the ownership
// boundaries. Body steps can stretch the author's nominal duration.
export function stagePlan(score: Score, cast: Profile[]): StagePlan {
  if (!cast.length || cast.length > 3 || cast.length !== score.actions.length
    || new Set(cast.map(p => p.id)).size !== cast.length) throw Error('请指定一至三只不同的精灵。')
  const links = transferEnds(score.steps)
  const revisions = new Set<number>()
  const parts = cast.map((pet, slot): Part => {
    const packId = pet.packId
    if (!packId) throw Error('内置形象没有可定位的帧或模型接点。')
    const settings = pet.modelSettings?.packId === packId ? pet.modelSettings : undefined
    const part: Part = { packId, settings, slot, cues: [] }
    const steps = score.steps.filter(s => s.kind === 'body' && s.slot === slot).sort((a, b) => a.atMs - b.atMs)
    for (const step of steps) {
      const action = step.action
      const atom = action && score.atoms?.get(action)
      const plan = action && score.plans?.[slot]?.get(action)
      if (!action || !atom || !plan) throw Error('缺少经过预检的角色动作，请重新选择形象。')
      if (plan.catalogRevision !== undefined) {
        revisions.add(plan.catalogRevision)
        part.catalogRevision = plan.catalogRevision
      }
      const markers = atom.markers.map(m => ({ id: m.id,
        atMs: projectClipMarker(m.atMs, atom.durationMs, 0, step.durationMs) }))
      const timing = { durationMs: step.durationMs, markers }
      const contacts = markers.filter(m => links.some(link =>
        (link.from === slot && link.step.atMs === step.atMs + m.atMs)
          || (link.to === slot && link.step.atMs + link.step.durationMs === step.atMs + m.atMs)))
      if (step.marker && !markers.some(m => m.id === step.marker)) throw Error('动作缺少计划标记。')
      const required = new Set(contacts.map(m => m.id))
      if (step.marker) required.add(step.marker)
      const media = mediaFor(plan, part, action, timing, [...required])
      const first = part.cues[0]?.media
      if (first && (first.kind !== media.kind || (first.kind !== 'strip' && media.kind !== 'strip'
        && first.take.revision !== media.take.revision))) throw Error('同一演员的形象或模型修订发生变化，请重新预检。')
      part.cues.push({ stepId: step.id, atMs: step.atMs, action, timing, media })
    }
    if (!part.cues.length) throw Error('有演员缺少可定位的动作轨道。')
    return part
  })
  if (revisions.size > 1) throw Error('动作目录已更新，请重新预检。')
  if (parts.filter(p => p.cues[0]!.media.kind !== 'strip').length > modelLimit) {
    throw Error('三维画布最多两块，请让一只精灵改用已安装的二维形象。')
  }
  function stop(slot: number, atMs: number): Stop {
    const found = parts[slot]?.cues.flatMap(cue => cue.timing.markers
      .filter(m => m.atMs + cue.atMs === atMs)
      .map(m => ({ slot, atMs, cue, marker: m.id })))
    if (found?.length !== 1) throw Error('交接时刻缺少唯一的动作标记。')
    return found[0]!
  }
  const flights = links.map(({ step, from, to }) => ({
    step, from: stop(from, step.atMs), to: stop(to, step.atMs + step.durationMs),
  }))
  return { parts, flights, props: score.steps.filter(s => s.kind === 'prop') }
}

export function cueAt(part: Part, ms: number) {
  const cue = part.cues.reduce((found, next) => next.atMs <= ms ? next : found, part.cues[0]!)
  // Freeze outside the assigned interval. Even looped media cannot wrap to
  // its first frame when the director holds the final pose between steps.
  const elapsedMs = Math.max(0, Math.min(ms - cue.atMs, cue.timing.durationMs - .001))
  const { timing, media } = cue
  if (media.kind === 'strip') {
    const frame = sampleFrame(media.asset, elapsedMs, timing)
    return { cue, elapsedMs, sourceMs: frame * 1000 / media.asset.fps, frame }
  }
  const sourceMs = sampleModel(media.model, media.take.clip!, { elapsedMs, timing })
  return { cue, elapsedMs, sourceMs }
}

export function flightPoint(flight: Flight, ms: number, a: Point, b: Point): Point {
  const t = Math.max(0, Math.min(1, (ms - flight.from.atMs) / (flight.to.atMs - flight.from.atMs)))
  const height = flight.step.route === 'line' ? 0 : Math.min(72, Math.abs(b.x - a.x) * .3, a.y, b.y)
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t - 4 * t * (1 - t) * height }
}
