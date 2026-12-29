import type { FairyProps } from '../appearance/drawFairy'
import type { PetId } from '../preview/model'
import type { Line, Scene } from './model'

export const sceneAction: Record<Scene, string> = {
  summon: 'happy', head: 'touched', idle: 'idle', play: 'playing', land: 'happy',
}

export function actionPose(action: string): FairyProps['pose'] {
  if (['happy', 'touched', 'done', 'playing', 'dragging', 'restored'].includes(action)) return 'happy'
  if (action === 'listening' || action === 'talking') return 'listening'
  if (action === 'tired' || action === 'low') return 'tired'
  if (action === 'sleep' || action === 'empty') return 'sleep'
  return 'idle'
}

// One history per slot and library. Cooldowns are measured from presentation,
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

export interface Cue { message: string; action: string }
export interface WindowCue extends Cue { member: number; expires: number }

// Only local gestures and presentation data cross this boundary. A gesture
// never supplies a line ID, library, text, service or audio token to main.
export function lineChannel(id: PetId, revision: number) {
  try { return new window.BroadcastChannel('ai-fairy:lines:v1:' + id + '/' + revision) }
  catch { return undefined }
}
