import type { Profile } from '../profiles/model'
import type { Opportunity, RuleCandidate } from '../runtime/opportunity'
import type { RuntimeRules } from '../runtime/rules'
import type { SingleSequence } from '../runtime/single'
import { prepareExpressions } from './actions'
import type { PsychologyModule, Variant } from './config'
import { decide, type Decision, type EventKind, type Resolved } from './engine'
import { acknowledge, recordDecision, stimulate } from './live'

export interface IdleRecipe {
  revision: number
  rate: number
  catalogRevision?: number
  events: EventKind[]
}
export function idleDelay(ms: number, rate = 1) {
  if (!(ms > 0 && rate > 0)) return 0
  return Math.max(10_000, Math.min(3_600_000, Math.round(ms / Math.min(2, Math.max(.5, rate)))))
}

export function idleSettings(seconds: number, rules: RuntimeRules | undefined, recipe?: IdleRecipe) {
  if (!recipe) return {seconds, rules}
  const interval = idleDelay(seconds * 1000, recipe.rate)
  return {
    seconds: interval / 1000,
    rules: rules && {...rules, candidates: rules.candidates.map(row =>
      row.event === 'pet.idle' ? {...row, afterMs: idleDelay(row.afterMs, recipe.rate)} : row)},
  }
}

export interface PlannedScene {
  ticket: Decision
  sequence: SingleSequence
  lineTag?: string
  receipt: (stage: 'playing' | 'cancelled' | 'completed') => Promise<boolean>
}

// Explicitly assigned rules own this scene. Expose them to the same draw
// after the legacy condition and time checks, without invoking selectRule.
async function published(module: PsychologyModule, set: RuntimeRules, rows: RuleCandidate[], kind: EventKind) {
  const requests = new Map<string, Promise<SingleSequence | undefined>>()
  const prepared = await Promise.all(rows.map(async row => {
    const key = [row.sourceId,row.actionId,row.allowFallback].join('/')
    const pending = requests.get(key) ?? set.resolve(row).catch(() => undefined)
    requests.set(key,pending)
    return {row,sequence:await pending}
  }))
  const sequences = new Map<Variant,SingleSequence>()
  const config: PsychologyModule = {...module, intents:[], expressions:[]}
  const seen = new Set<string>()
  for (const {row,sequence} of prepared) {
    const id = ('rule:' + row.sourceId + ':' + row.ruleId).slice(0,128)
    const key = sequence && sequence.sourceId + '/' + sequence.actionId
    if (key && seen.has(key)) continue
    if (key) seen.add(key)
    const variant: Variant = {sourceId:row.sourceId, actionId:row.actionId, weight:1, allowFallback:row.allowFallback}
    if (sequence && (!sequence.substitute || row.allowFallback)) sequences.set(variant,sequence)
    config.intents!.push({id, expression:id, on:kind, priority:row.priority, weight:row.weight, cooldownMs:row.cooldownMs})
    config.expressions!.push({id, variants:[variant]})
  }
  function resolve(variant: Variant): Resolved | undefined {
    const result = sequences.get(variant)
    if (result) return {sourceId:result.sourceId,actionId:result.actionId}
  }
  return {config,resolve,revision:set.revision,get:(variant: Variant) => ({sequence:sequences.get(variant)})}
}

// The event's wall-clock expiry belongs to the scene host. Only goals and
// receipts use the native monotonic clock, never the system date.
export async function planScene(pet: Profile, recipe: IdleRecipe, event: Opportunity,
  random: () => number, current: () => boolean, rules?: {set: RuntimeRules; rows: RuleCandidate[]}) {
  if (!current() || event.member !== 0 || event.petId !== pet.id) return
  const kind = event.name
  const mind = await stimulate(pet,kind,event.eventId)
  if (!current() || !mind || mind.snapshot.revision !== recipe.revision) return
  const {module,state,now} = mind
  const plan = rules ? await published(module,rules.set,rules.rows,kind) :
    await prepareExpressions(pet,module,kind,{current}).then(result => ({...result,config:module}))
  if (!current() || recipe.catalogRevision !== undefined && plan.revision !== recipe.catalogRevision) return
  const ticket = decide(state,plan.config,kind,{random,resolve:plan.resolve,traceId:event.eventId,
    catalogRevision:plan.revision,expires:now + Math.min(3000,event.expires-event.at)})
  if (mind.snapshot.local.tracking) await recordDecision(pet,ticket)
  if (!current() || !ticket.chosen) return
  const {variant} = ticket.chosen
  const sequence = plan.get(variant)?.sequence
  if (!sequence) return
  const result: PlannedScene = {ticket,sequence,lineTag:variant.lineTag,
    receipt:stage => acknowledge(pet,ticket,stage)}
  return result
}
