import type { Action } from '../appearance/actions'
import type { ActionId } from '../appearance/actionProtocol'
import type { Score } from '../play/score'

export const relayLabels = { catch: '接住并放回', return: '接住并反抛', rescue: '飞行救援', dodge: '侧身躲避', startle: '原地受惊' }
export type Response = keyof typeof relayLabels
export interface Relay { response: Response; meet: number; release: number; duration: number }
type Pose = { action: Action; message: string }

// The host computes both markers in the same units as the trajectory.
// A stalled presentation seeks directly into the current segment.
export function relayFrame(cue: Relay, role: 0 | 1, elapsed: number): Pose | undefined {
  const { meet, release, duration, response } = cue
  if (!(meet > 0 && meet < release && release <= duration && elapsed >= 0 && elapsed < duration)) return
  const contact = response !== 'dodge' && response !== 'startle'
  if (!role) {
    if (elapsed < meet || !contact) return { action: 'moving', message: '飞起来啦！' }
    if (elapsed < release) return { action: 'touched', message: '接住我啦！' }
    return { action: 'moving', message: response === 'return' ? '又飞回来啦！' : '慢慢落下…' }
  }
  if (elapsed < meet * .45) return { action: 'listening', message: '咦？' }
  if (response === 'dodge') return { action: 'moving', message: '闪开！' }
  if (response === 'startle') return { action: 'touched', message: '哇！' }
  if (elapsed < meet) return { action: response === 'rescue' ? 'moving' : 'playing', message: '我来接！' }
  if (elapsed < release) return { action: 'happy', message: '接稳啦！' }
  return response === 'return' ? { action: 'playing', message: '再来一次！' }
    : { action: 'restored', message: '安全放下啦。' }
}

// Preview uses the same body and dialogue choices. It cannot access the
// release command, reservation channel, event bus or relationship store.
export function relayScore(response: Response): Score {
  const cue = { response, meet: 1100, release: 1700, duration: 2600 }
  const score: Score = { title: relayLabels[response], duration: cue.duration, steps: [], lines: {}, actions: [] }
  for (const slot of [0, 1] as const) {
    const bindings = new Map<ActionId, string>()
    const marks = [0, cue.meet * .45, cue.meet, cue.release, cue.duration]
    marks.slice(0, -1).forEach((atMs, i) => {
      const phase = relayFrame(cue, slot, atMs)!
      const action: ActionId = `core:${phase.action}`
      const durationMs = marks[i + 1]! - atMs
      const id = `relay-${slot}-${i}`
      bindings.set(action, phase.action)
      score.steps.push({ id, slot, atMs, durationMs, action, kind: 'body' },
        { id: id + '-line', slot, atMs, durationMs, text: phase.message, kind: 'dialogue' })
    })
    score.actions.push(bindings)
  }
  return score
}
