import { actionNames, type Action } from '../appearance/actions'
import type { Profile } from '../profiles/model'
import { newId } from '../studio/model'
import type { Phase } from '../work/model'
import { prepareExpressions } from './actions'
import { decide, type EventKind } from './engine'
import { recordDecision, stimulate } from './live'

export type HostPhase = Extract<EventKind,`work.${string}` | `chat.${string}`>
export type ReportPhase = (pet:Profile, kind:HostPhase, allowPose?:boolean) => Promise<Action|undefined>
export const workEvents: Record<Phase,HostPhase> = {
  thinking:'work.started',busy:'work.running',waiting:'work.waiting',done:'work.completed',failed:'work.failed',
}

// The host retains the factual message and any required controls. Only an
// unassigned sustained body slot can accept a suggestion. A reply action,
// voice, confirmation or terminal message already owns that channel.
export const reportPhase: ReportPhase = async (pet,kind,allowPose = false) => {
  const id = newId()
  const mind = await stimulate(pet,kind,id)
  if (!mind || !mind.module.intents?.some(i => i.on === kind)) return
  const canSuggest = allowPose && (kind === 'work.started' || kind === 'work.running')
  const plan = canSuggest ? await prepareExpressions(pet,mind.module,kind).catch(() => undefined) : undefined
  const ticket = decide(mind.state,mind.module,kind,{
    random:Math.random, traceId:id, catalogRevision:plan?.revision, expires:mind.now + 3000,
    blocked:!canSuggest ? 'occupied' : !plan ? 'unavailable' : undefined,
    resolve:variant => {
      const target = plan?.resolve(variant)
      if (!target || target.blocked) return target
      if (target.sourceId !== 'builtin' || !target.actionId.startsWith('core:') ||
          !Object.hasOwn(actionNames,target.actionId.slice(5))) return {...target,blocked:'body-only'}
      return target
    },
  })
  if (mind.snapshot.local.tracking) await recordDecision(pet,ticket)
  // A pose hint is not a completed action. It cannot claim rewards.
  return ticket.chosen?.target.actionId.slice(5) as Action | undefined
}
