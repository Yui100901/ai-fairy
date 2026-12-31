import type { ActionId } from '../appearance/actionProtocol'
import { exactStrip, stripRange } from '../appearance/atomic'
import { builtinLibrary } from '../appearance/builtinLibrary'
import { builtinSnapshot, queryCatalog, type CatalogSnapshot } from '../appearance/catalog'
import { displayOrder, modelChoices, modelContact } from '../appearance/model3d'
import { resolveAction, type Plan } from '../appearance/pack'
import type { Visual } from '../profiles/model'
import { permitted, prepareSingle, reference, resolveSingle, type SingleSequence } from './single'
import type { Cue } from '../social/scene'
import type { Variant } from '../psychology/config'
import type { Plan as Proposal } from '../psychology/bridge'

interface Resolved {
  sourceId:string
  actionId:ActionId
  roles?:Variant['roles']
  blocked?:string
}

// A social program is an observation of a native reservation. Never turn a
// catalog demo or the second leg of a relay into a new single-actor command.
export function socialExpression(variant: Variant, reservation?: {
  cue: Cue
  participants: {id: string; member: number}[]
  permitted: boolean
  handoff: boolean
}): Resolved {
  const {sourceId, actionId, slots = 2, roles} = variant
  const result = {sourceId, actionId, roles}
  const deny = (blocked: string) => ({...result, blocked})
  const program = builtinLibrary.composites.find(c => c.id === actionId)
  if (sourceId !== builtinLibrary.id || !program || !actionId.startsWith('social:')) return deny('preview-only')
  if (!reservation?.permitted || reservation.cue.start === null) return deny('reservation')
  const {cue, participants} = reservation
  if (actionId !== 'social:' + cue.action || !Number.isSafeInteger(cue.interaction) || cue.interaction <= 0 ||
    (cue.segment !== 0 && cue.segment !== 1)) return deny('program')
  if (participants.length !== slots || new Set(participants.map(p => p.id)).size !== slots ||
    participants.some(p => !p.id || p.member !== 0)) return deny('participants')
  if (roles?.length !== slots || roles[0] !== 'initiator' ||
      roles[1] !== (cue.action === 'watch' ? 'observer' : 'responder')) return deny('roles')
  if (slots === 3) {
    if (roles[2] !== 'relay' || cue.segment !== 1 || !reservation.handoff) return deny('handoff')
  } else if (slots !== program.slots || cue.segment !== 0) return deny('slots')
  return result
}

// Selection inside the renderer is weighted. An action with required
// contact points must support them on *every* take it could actually draw.
export function checkedMedia(plan: Plan, pet: Visual, action: ActionId, revision: number, markers: string[]) {
  if (!pet.packId || plan.catalogRevision !== revision) throw Error('catalog-revision')
  const settings = pet.modelSettings ?? undefined
  const mode = displayOrder(plan, pet.packId, settings)[0]
  if (mode === '3d' && plan.model && plan.modelBinding) {
    const binding = plan.modelBinding
    if (binding.packId !== pet.packId || !binding.revision) throw Error('model-revision')
    const choices = modelChoices(plan.model, binding, settings)
    if (!choices) return
    if (!markers.every(marker => choices.clips.every(clip =>
      modelContact({action: choices.action, clip, revision: binding.revision}, action, marker)))) {
      throw Error('missing-marker')
    }
    return choices.action
  }
  if (mode !== '2d' || !plan.candidates.length) return
  for (const candidate of plan.candidates) {
    if (candidate.kind === 'strip') stripRange(candidate)
    if (!markers.every(marker => exactStrip(plan, candidate, marker))) throw Error('missing-marker')
  }
  return plan.resolvedAction
}

// Resolve only the authorized presentation. An unavailable surface or a
// different fallback invalidates the plan and cannot trigger another choice.
export async function prepareExpression(pet:Visual, ticket:Proposal, current:()=>boolean,
  catalog?: CatalogSnapshot, load = resolveAction):Promise<SingleSequence|undefined> {
  const chosen = ticket.chosen
  if (!chosen || !current()) return
  const {variant, target} = chosen
  const {sourceId, actionId} = variant
  const query = {sourceId, actionId, entry:'rule' as const, slots:1}
  const builtin = !catalog && sourceId === 'builtin'
  const snapshot = catalog ?? (builtin ? builtinSnapshot(query) : await queryCatalog(query))
  if (!current() || !builtin && snapshot.revision !== ticket.catalogRevision) return
  const item = snapshot.items.find(row => row.sourceId===sourceId && row.actionId===actionId && permitted(row,'rule'))
  if (!item || target.sourceId !== sourceId) return
  const sequence = await prepareSingle(item,pet,'rule',variant.allowFallback,async(owner,source,id)=>{
    if (!current()) return
    const markers = item.composite?.segments.flatMap(s =>
      s.steps.flatMap(step => step.action === id && step.marker ? [step.marker] : [])) ?? []
    if (!owner.packId) return markers.length ? undefined : resolveSingle(owner,source,id)
    const result = await load(owner.packId,id,{petId:owner.id,sourceId:source})
    const actual = checkedMedia(result,owner,id,ticket.catalogRevision,markers)
    if (actual && actual !== (item.atom ? target.actionId : id)) throw Error('unexpected-fallback')
    return actual as ActionId|undefined
  })
  return current() && reference(sequence) === reference(target) ? sequence : undefined
}
