import type { SingleProp } from '../runtime/single'
import { openChannel } from '../runtime/channel'
export { actionPose } from '../appearance/actions'
import type { PetId } from '../preview/model'
import { actions, type Behavior, type LineCondition, type Rule, type Scene } from './model'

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
  partId?: string
  gesture?: import('../appearance/partBindings').PartGesture
  // Pure physical phases keep their own animation and text when no match
  // exists. They must never borrow an unrelated line from an older book.
  specific?: boolean
}

export interface Cue { paint?:(canvas:HTMLCanvasElement)=>void; message: string; action: string; sourceId?: string; round?: number; prop?: SingleProp }
export interface WindowCue extends Cue {
  ornament?: import('../calendar/clock').Ornament
  member: number
  expires: number
  shortcut?: string
  landingEventId?: string
  interactionId?: string
  // Only a validated part ticket may animate an otherwise text-only body contact.
  partReceipt?: string
  packBinding?: boolean
  textOnly?: boolean
  stillCaption?: boolean
  confirm?: boolean
}

// Only local gestures and presentation data cross this boundary. A gesture
// never supplies a line ID, library, text, service or audio token to main.
export function lineChannel(id: PetId, revision: number) {
  try { return openChannel('ai-fairy:lines:v1:' + id + '/' + revision) }
  catch { return undefined }
}
