import { openChannel } from '../runtime/channel'
import type { Pose } from '../appearance/actions'
import type { PetId } from '../preview/model'
import { actions, type Behavior, type Line, type Rule, type Scene } from './model'

export const sceneAction: Record<Scene, string> = {
  summon: 'happy', head: 'touched', idle: 'idle', play: 'playing', land: 'happy',
}

export function actionPose(action: string): Pose {
  if (['happy', 'touched', 'done', 'playing', 'dragging', 'restored'].includes(action)) return 'happy'
  if (action === 'listening' || action === 'talking') return 'listening'
  if (action === 'tired' || action === 'low') return 'tired'
  if (action === 'sleep' || action === 'empty') return 'sleep'
  return 'idle'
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

// One history per instance and library. Cooldowns are measured from presentation,
// never from an abandoned load. Exclude repeats only within the winning tier.
export function linePicker() {
  const previous = new Map<Scene, string>()
  const until = new Map<string, number>()
  return (lines: Line[], scene: Scene, now = Date.now(), random = Math.random) => {
    const eligible = lines.filter(line => line.scene === scene && (until.get(line.id) ?? 0) <= now)
    if (!eligible.length) return
    const highest = Math.max(...eligible.map(line => line.priority))
    const tier = eligible.filter(line => line.priority === highest)
    const pool = tier.length > 1 ? tier.filter(line => line.id !== previous.get(scene)) : tier
    let ticket = random() * pool.reduce((sum, line) => sum + line.weight, 0)
    for (const line of pool) {
      ticket -= line.weight
      if (ticket >= 0) continue
      previous.set(scene, line.id)
      until.set(line.id, now + line.cooldown * 1000)
      return line
    }
  }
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

  function choose(lines: Line[], scene: Scene, rule: Effective, now = Date.now(), random = Math.random) {
    if (!ready(scene, rule, now)) return
    const selected = rule.lineIds
    const candidates = selected ? lines.filter(line => selected.includes(line.id)) : lines
    const line = pick(candidates, scene, now, random)
    if (!line && !rule.action) return
    last.set(scene, now)
    return { line, message: line?.text ?? '', action: rule.action ?? line?.action ?? sceneAction[scene] }
  }
  return { ready, choose }
}

export interface Cue { message: string; action: string }
export interface WindowCue extends Cue { member: number; expires: number }

// Only local gestures and presentation data cross this boundary. A gesture
// never supplies a line ID, library, text, service or audio token to main.
export function lineChannel(id: PetId, revision: number) {
  try { return openChannel('ai-fairy:lines:v1:' + id + '/' + revision) }
  catch { return undefined }
}
