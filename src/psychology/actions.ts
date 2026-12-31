import type { ActionId, ActionLibrary } from '../appearance/actionProtocol'
import { exactStrip, stripRange } from '../appearance/atomic'
import { builtinLibrary } from '../appearance/builtinLibrary'
import { queryCatalog, readLibrary, type CatalogItem, type CatalogSnapshot } from '../appearance/catalog'
import { displayOrder, modelChoices, modelContact } from '../appearance/model3d'
import { resolveAction, type Plan } from '../appearance/pack'
import type { Visual } from '../profiles/model'
import { permitted, prepareSingle, reference, resolveSingle, type SingleSequence } from '../runtime/single'
import type { Cue } from '../social/scene'
import type { PsychologyModule, Variant } from './config'
import { variantsFor, type EventKind, type Resolved } from './engine'

export interface ExpressionPlan extends Resolved {
  requested: string
  chain: string[]
  sequence?: SingleSequence
  revision: number
}

interface Options {
  catalog?: CatalogSnapshot
  read?: typeof readLibrary
  media?: typeof resolveAction
  occupied?: boolean
  current?: () => boolean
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

// Only the house can read the published catalog. This prepares immutable
// targets for one opportunity. It never starts playback or draws a variant.
export async function prepareExpressions(pet: Visual, module: PsychologyModule, kind: EventKind, options: Options = {}) {
  const snapshot = options.catalog ?? await queryCatalog({entry: 'rule', slots: 1})
  const {revision} = snapshot
  const items = new Map(snapshot.items.filter(row => permitted(row, 'rule')).map(row => [reference(row), row]))
  const plans = new Map<Variant, ExpressionPlan>()
  const libraries = new Map<string, Promise<ActionLibrary>>()
  const media = new Map<string, Promise<Plan>>()
  const current = options.current ?? (() => true)
  const read = options.read ?? readLibrary
  const load = options.media ?? resolveAction
  async function check(item: CatalogItem) {
    const {sourceId, actionId} = item
    const dep = module.dependencies?.find(d => d.sourceId === sourceId)
    if (dep && !dep.actions.includes(actionId) || !dep && sourceId !== 'builtin') return 'undeclared-action'
    const pending = libraries.get(sourceId) ?? read(sourceId)
    libraries.set(sourceId, pending)
    const library = await pending
    if ((library.major ?? 1) !== (dep?.major ?? 1)) return 'dependency-version'
    if (library.revision !== item.version || library.hidden?.includes(actionId)) return 'source-revision'
  }
  async function prepare(variant: Variant): Promise<ExpressionPlan> {
    const requested = reference(variant)
    const {sourceId, actionId, roles, slots = 1} = variant
    const result: ExpressionPlan = {sourceId, actionId, requested, revision, roles, chain: [requested]}
    const deny = (blocked: string) => ({...result, blocked})
    if (!current()) return deny('stale')
    if (options.occupied && variant.interrupt === 'whenIdle') return deny('occupied')
    if (slots !== 1 || roles && (roles.length !== 1 || roles[0] !== 'initiator') || actionId.startsWith('social:')) {
      return deny(sourceId === 'builtin' && actionId.startsWith('social:') ? 'native-only' : 'preview-only')
    }
    const item = items.get(requested)
    if (!item) return deny('entry-unavailable')
    let reason = 'missing-media'
    try {
      const problem = await check(item)
      if (problem) return deny(problem)
      const sequence = await prepareSingle(item, pet, 'rule', variant.allowFallback, async (owner, source, id) => {
        if (!current()) throw Error('stale')
        const markers = item.composite?.segments.flatMap(s =>
          s.steps.flatMap(step => step.action === id && step.marker ? [step.marker] : [])) ?? []
        if (!owner.packId) {
          if (markers.length) throw Error('missing-marker')
          return resolveSingle(owner, source, id)
        }
        const key = reference({sourceId:source, actionId:id})
        const pending = media.get(key) ?? load(owner.packId, id, {petId:owner.id, sourceId:source})
        media.set(key, pending)
        const actual = checkedMedia(await pending, owner, id, revision, markers)
        if (!actual) return
        if (actual !== id) {
          if (!variant.allowFallback) { reason = 'fallback-denied'; return }
          // A renderer may supply an idle image for an unknown custom
          // action. Only its declared substitute may satisfy that request.
          if (!id.startsWith('core:') && item.atom?.fallback !== actual) return
          if (actual === 'core:idle' && item.atom?.fallback !== actual) return
          result.chain.push(source + '/' + actual)
        }
        return actual as ActionId
      })
      if (!current()) return deny('stale')
      const target = reference(sequence)
      if (target !== requested && result.chain.at(-1) !== target) result.chain.push(target)
      return {...result, actionId:sequence.actionId, sequence}
    } catch (e) {
      if (e instanceof Error && ['catalog-revision','model-revision','missing-marker','stale'].includes(e.message)) return deny(e.message)
      return deny(reason)
    }
  }
  const unique = [...new Set(variantsFor(module, kind).map(row => row.variant))]
  // Avoid issuing an unbounded batch of native metadata requests from a recipe.
  for (let index = 0; index < unique.length && current(); index += 8) {
    await Promise.all(unique.slice(index, index + 8).map(async variant => plans.set(variant, await prepare(variant))))
  }
  function get(variant: Variant) {
    const plan = plans.get(variant)
    if (!plan || current()) return plan
    return {...plan, blocked:'stale', sequence:undefined}
  }
  function resolve(variant: Variant): Resolved | undefined {
    const plan = get(variant)
    if (!plan) return
    const {sourceId, actionId, roles, blocked} = plan
    return {sourceId, actionId, roles, blocked}
  }
  return {revision, get, resolve}
}
