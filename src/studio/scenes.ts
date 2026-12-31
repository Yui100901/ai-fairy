import type { SingleProp } from '../runtime/single'
import { weighted } from '../runtime/opportunity'
import { openChannel } from '../runtime/channel'
export { actionPose } from '../appearance/actions'
import type { PetId } from '../preview/model'
import { actions, type Behavior, type Line, type LineCondition, type Rule, type Scene } from './model'

export const sceneAction: Record<Scene, string> = {
  summon: 'happy', head: 'touched', idle: 'idle', play: 'playing', land: 'happy',
}

type Effective = Rule & { enabled: boolean; cooldown: number }

export function resolveBehavior(local?: Behavior, preset?: Behavior, legacySeconds = 90) {
  const seconds = local?.idleSeconds ?? preset?.idleSeconds ?? legacySeconds
  const idleSeconds = Number.isInteger(seconds) && (seconds === 0 || (seconds >= 10 && seconds <= 3600))
    ? seconds : 90
  function event(scene: Scene): Effective {
    const override = local?.events?.[scene]
    const base = preset?.events?.[scene]
    const action = override?.action ?? base?.action
    const cooldown = override?.cooldown ?? base?.cooldown ?? 0
    return {
      enabled: override?.enabled ?? base?.enabled ?? true,
      cooldown: Number.isInteger(cooldown) && cooldown >= 0 && cooldown <= 3600 ? cooldown : 0,
      action: action && Object.hasOwn(actions, action) ? action : undefined,
      lineIds: override?.lineIds ?? base?.lineIds,
    }
  }
  return { idleSeconds, event }
}

export interface LineSignal extends LineCondition {
  // Pure physical phases keep their own animation and text when no match
  // exists. They must never borrow an unrelated line from an older book.
  specific?: boolean
}

// One history per instance and library. Cooldowns are measured from presentation,
// never from an abandoned load. Exclude repeats only within the winning tier.
export function linePicker() {
  const previous = new Map<Scene, string>()
  const until = new Map<string, number>()
  function preview(lines: Line[], scene: Scene, now: number, random: () => number, signal?: LineSignal) {
    const eligible = lines.filter(line => line.scene === scene && (until.get(line.id) ?? 0) <= now &&
      (line.stage === undefined || line.stage === signal?.stage) &&
      (line.hotspot === undefined || line.hotspot === signal?.hotspot) &&
      (!signal?.specific || line.stage || line.hotspot))
    if (!eligible.length) return
    const specificity = (line: Line) => Number(!!line.stage) + Number(!!line.hotspot)
    const best = Math.max(...eligible.map(specificity))
    const matches = eligible.filter(line => specificity(line) === best)
    const highest = Math.max(...matches.map(line => line.priority))
    const tier = matches.filter(line => line.priority === highest)
    const pool = tier.length > 1 ? tier.filter(line => line.id !== previous.get(scene)) : tier
    const line = weighted(pool, random)
    if (!line) return
    return {
      line,
      commit(at: number) {
        previous.set(scene, line.id)
        until.set(line.id, at + line.cooldown * 1000)
      },
    }
  }
  function pick(lines: Line[], scene: Scene, now = Date.now(), random = Math.random, signal?: LineSignal) {
    const result = preview(lines, scene, now, random, signal)
    result?.commit(now)
    return result?.line
  }
  return Object.assign(pick, { preview })
}

// Check the event before reading any library. Commit both cooldowns only
// after the caller has verified that this presentation is still current.
export function sceneHistory() {
  const last = new Map<Scene, number>()
  const pick = linePicker()
  function ready(scene: Scene, rule: Effective, now = Date.now()) {
    const shown = last.get(scene)
    return rule.enabled && (shown === undefined || now >= shown + rule.cooldown * 1000)
  }

  function prepare(lines: Line[], scene: Scene, rule: Effective, now: number, random: () => number, signal?: LineSignal) {
    if (!ready(scene, rule, now)) return
    const selected = rule.lineIds
    const candidates = selected ? lines.filter(line => selected.includes(line.id)) : lines
    const ticket = pick.preview(candidates, scene, now, random, signal)
    const line = ticket?.line
    if (!line && (!rule.action || signal?.specific)) return
    const safe = line?.action && Object.hasOwn(actions, line.action) ? line.action : undefined
    const choice = { line, message: line?.text ?? '', action: rule.action ?? safe ?? sceneAction[scene] }
    let done = false
    function commit(at: number) {
      if (done || !ready(scene, rule, at)) return
      done = true
      last.set(scene, at)
      ticket?.commit(at)
      return choice
    }
    return { choice, commit }
  }

  function choose(lines: Line[], scene: Scene, rule: Effective, now = Date.now(), random = Math.random, signal?: LineSignal) {
    return prepare(lines, scene, rule, now, random, signal)?.commit(now)
  }
  return { ready, choose, prepare }
}

export interface Cue { message: string; action: string; sourceId?: string; round?: number; prop?: SingleProp }
export interface WindowCue extends Cue {
  ornament?: import('../calendar/clock').Ornament
  member: number
  expires: number
  confirm?: boolean
  shortcut?: string
  landingEventId?: string
  interactionId?: string
  textOnly?: boolean
}

// Only local gestures and presentation data cross this boundary. A gesture
// never supplies a line ID, library, text, service or audio token to main.
export function lineChannel(id: PetId, revision: number) {
  try { return openChannel('ai-fairy:lines:v1:' + id + '/' + revision) }
  catch { return undefined }
}
