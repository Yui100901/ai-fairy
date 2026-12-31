import { actionNames, type Action } from '../appearance/actions'
import type { Profile } from '../profiles/model'
import type { Phase } from '../work/model'
import type { EventKind } from './engine'
import { stimulate } from './bridge'

export type HostPhase = Extract<EventKind,`work.${string}` | `chat.${string}`>
export type ReportPhase = (pet:Profile, kind:HostPhase, proof:string, allowPose?:boolean) => Promise<Action|undefined>
export const workEvents: Record<Phase,HostPhase> = {
  thinking:'work.started',busy:'work.running',waiting:'work.waiting',done:'work.completed',failed:'work.failed',
}

// The host retains the factual message and any required controls. Only an
// unassigned sustained body slot can accept a suggestion. A reply action,
// voice, confirmation or terminal message already owns that channel.
export const reportPhase: ReportPhase = async (pet,kind,proof,allowPose = false) => {
  // A native inbox grant or the active chat request correlates this edge.
  // Rust replaces transport references with anonymous IDs before appraisal.
  if (!proof) return
  const open = allowPose && (kind === 'work.started' || kind === 'work.running')
  const ticket = await stimulate(pet,kind,proof,{bodyOccupied:!open})
  const target = ticket?.chosen?.target
  if (!open || target?.sourceId !== 'builtin' || !target.actionId.startsWith('core:')) return
  const pose = target.actionId.slice(5)
  // A sustained pose is a hint. It never earns playback or completion credit.
  if (Object.hasOwn(actionNames,pose)) return pose as Action
}
