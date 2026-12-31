import type { Intent, PsychologyModule, Variant } from '../config'
import { fields, interpolate, matches } from './fields'
import { clamp, type MindContext, type MindState } from './model'
import { demand, recoverNeeds } from './needs'
import type { EventKind } from './options'
import { project } from './state'

export interface Resolved {
  sourceId: string
  actionId: string
  roles?: readonly string[]
  blocked?: string
}
export interface DecisionOptions extends MindContext {
  random: () => number
  randomIndex?: number
  traceId?: string
  catalogRevision?: number
  expires?: number
  chance?: number
  inheritedChance?: number
  silentWeight?: number
  upstreamAccepted?: boolean
  temperature?: number
  blocked?: string
  resolve?: (variant: Variant, intent: Intent) => Resolved | undefined
  eligible?: (intent: Intent) => string | undefined
}
export interface Candidate {
  intentId: string
  variant: Variant
  target: Resolved
  baseWeight: number
  preference: number
  contributions: {field: string; input?: number; score: number}[]
  utility: number
  priority: number
  conditional: number
  probability: number
  cooldownMs: number
}
export interface Decision {
  traceId: string
  decisionId: string
  kind: EventKind
  owner: string
  version: number
  revision: number
  catalogRevision: number
  expires: number
  at: number
  temperature: number
  randomIndex: number
  draw?: number
  reason: string
  chance: number
  quiet: number
  candidates: Candidate[]
  excluded: {intentId: string; variant?: Variant; reason: string; remainingMs?: number}[]
  chosen?: Candidate
}

function expression(config: PsychologyModule, intent: Intent) {
  return config.expressions?.find(row => row.id === intent.expression)?.variants ?? []
}
export function variantsFor(config: PsychologyModule, kind: EventKind) {
  return (config.intents ?? []).filter(item => item.on === kind)
    .flatMap(intent => expression(config, intent).map(variant => ({variant, intent})))
}

export function decide(state: MindState, config: PsychologyModule, kind: EventKind, options: DecisionOptions): Decision {
  const {version, revision, owner, at} = state
  const temperature = options.temperature ?? config.behavior?.temperature ?? 1
  const traceId = options.traceId ?? state.recent.at(-1)?.rootId ?? kind + '-' + version
  const decision: Decision = {
    owner, traceId, decisionId: traceId + ':' + version, kind, version, revision,
    catalogRevision: options.catalogRevision ?? 0, at, expires: options.expires ?? at + 3000,
    temperature, randomIndex: options.randomIndex ?? 0, reason: 'empty', chance: 0, quiet: 1, candidates: [], excluded: [],
  }
  if (options.blocked || state.paused || decision.expires <= at) {
    decision.reason = options.blocked || (state.paused ? 'paused' : 'expired')
    return decision
  }
  if (!Number.isFinite(temperature) || temperature <= 0) return {...decision, reason: 'temperature'}
  const {candidates, excluded} = decision
  const read = fields(state, options)
  const latest = state.history.at(-1)
  const pool: {priority: number; rows: Candidate[]; logWeight: number; nominal: number}[] = []
  for (const intent of config.intents ?? []) {
    if (intent.on !== kind) continue
    const {id: intentId, priority = 0, cooldownMs = 0, preference = 1} = intent
    const history = [...state.history].reverse().find(item => item.intentId === intentId)
    const reject = (reason: string, variant?: Variant, remainingMs?: number) => {
      excluded.push({intentId, reason, variant, remainingMs})
    }
    const blocked = options.eligible?.(intent)
    if (blocked) { reject(blocked); continue }
    if (history && history.until > at) { reject('cooldown', undefined, history.until - at); continue }
    if (!matches(intent, read)) { reject('condition'); continue }
    const nominal = intent.fixedWeight ?? intent.weight * preference
    if (!(nominal > 0 && Number.isFinite(nominal))) { reject('weight'); continue }
    const contributions: Candidate['contributions'] = []
    for (const term of intent.score ?? []) {
      const input = read(term.field)
      contributions.push({field: term.field, input, score: interpolate(term, input, 0)})
    }
    if (latest?.intentId === intentId) {
      if (latest.status === 'playing') contributions.push({field: 'inertia', score: intent.inertia ?? 0})
      else contributions.push({field: 'repeat', score: -(intent.repeatPenalty ?? 0)})
    }
    for (const {key, score} of demand(state, config, intentId)) {
      contributions.push({field: 'demand.' + key, score})
    }
    const utility = intent.fixedWeight === undefined ? contributions.reduce((sum, row) => sum + row.score, 0) : 0
    const rows: Candidate[] = []
    const seen = new Set<string>()
    for (const variant of expression(config, intent)) {
      if (!(variant.weight > 0) || !Number.isFinite(variant.weight)) { reject('variant-weight', variant); continue }
      const intensity = options.intensity ?? 0
      if (intensity < (variant.intensityMin ?? 0) || intensity > (variant.intensityMax ?? 100)) {
        reject('intensity', variant); continue
      }
      const target = options.resolve ? options.resolve(variant, intent) : variant
      if (!target) { reject('unavailable', variant); continue }
      if ('blocked' in target && target.blocked) { reject(target.blocked, variant); continue }
      if ((target.sourceId !== variant.sourceId || target.actionId !== variant.actionId) && !variant.allowFallback) {
        reject('fallback-denied', variant); continue
      }
      const key = JSON.stringify([target.sourceId, target.actionId, 'roles' in target && target.roles || []])
      if (seen.has(key)) { reject('duplicate', variant); continue }
      seen.add(key)
      rows.push({intentId, variant, target, priority, cooldownMs, baseWeight: intent.weight, preference,
        contributions, utility, conditional: 0, probability: 0})
    }
    if (!rows.length) { reject('no-expression'); continue }
    // Shift in log space before exponentiation, preserving very small weights.
    const logWeight = Math.log(nominal) + clamp(utility / temperature, -1e100, 1e100)
    pool.push({rows, priority, logWeight, nominal})
  }
  if (!pool.length) return decision
  const best = Math.max(...pool.map(item => item.priority))
  const tier = pool.filter(item => item.priority === best)
  for (const item of pool) if (item.priority !== best) {
    for (const {intentId, variant} of item.rows) excluded.push({intentId, variant, reason: 'priority'})
  }
  const highest = Math.max(...tier.map(item => item.logWeight))
  const total = tier.reduce((sum, item) => sum + Math.exp(item.logWeight - highest), 0)
  const nominal = tier.reduce((sum, item) => sum + item.nominal, 0)
  const inherited = (options.inheritedChance ?? 1) * nominal / (nominal + Math.max(0, options.silentWeight ?? 0))
  const p = options.upstreamAccepted ? 1 : options.chance ?? config.behavior?.chance ?? inherited
  decision.chance = Number.isFinite(p) ? clamp(p, 0, 1) : 0
  decision.quiet = 1 - decision.chance
  for (const group of tier) {
    const intentShare = Math.exp(group.logWeight - highest) / total
    const subtotal = group.rows.reduce((sum, row) => sum + row.variant.weight, 0)
    for (const row of group.rows) {
      row.conditional = intentShare * row.variant.weight / subtotal
      row.probability = decision.chance * row.conditional
      candidates.push(row)
    }
  }
  decision.reason = 'quiet'
  if (decision.chance === 0) return decision
  const draw = options.random()
  if (!Number.isFinite(draw) || draw < 0 || draw >= 1) return {...decision, reason: 'invalid-draw'}
  decision.draw = draw
  if (draw >= decision.chance) return decision
  let cutoff = 0
  for (const row of candidates) {
    cutoff += row.probability
    if (draw < cutoff) { decision.chosen = row; break }
  }
  // At most the final rounding gap, never a second draw.
  decision.chosen ??= [...candidates].reverse().find(row => row.probability > 0)
  if (decision.chosen) decision.reason = 'selected'
  return decision
}

export function receipt(state: MindState, config: PsychologyModule, ticket: Decision, now: number,
  stage: 'playing' | 'cancelled' | 'completed', options: {catalogRevision?: number; permitted?: boolean; durationMs?: number} = {}) {
  const {chosen, decisionId} = ticket
  if (!chosen || !Number.isSafeInteger(now) || now < state.at || now < ticket.at || state.paused ||
      state.owner !== ticket.owner || ticket.revision !== state.revision ||
      options.catalogRevision !== undefined && options.catalogRevision !== ticket.catalogRevision) return state
  const previous = state.history.find(row => row.decisionId === decisionId)
  if (stage === 'playing') {
    if (state.version !== ticket.version || ticket.expires <= now || previous || options.permitted === false) return state
    const next = project(state, config, now)
    const row = {decisionId, intentId: chosen.intentId, at: now, until: now + chosen.cooldownMs,
      expires: now + clamp(options.durationMs ?? 60_000, 1, 3_600_000), status: stage}
    return {...next, version: state.version + 1, history: [...next.history.slice(-63), row]}
  }
  if (!previous || previous.status !== 'playing' || previous.expires <= now || chosen.intentId !== previous.intentId) return state
  const next = project(state, config, now)
  const status = options.permitted === false ? 'cancelled' as const : stage
  const history = next.history.map(row => row.decisionId === decisionId ? {...row, status} : row)
  const updated = {...next, history, version: state.version + 1}
  return status === 'completed' ? recoverNeeds(updated, config, chosen.intentId) : updated
}
