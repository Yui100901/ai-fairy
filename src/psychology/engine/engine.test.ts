import { describe, expect, test, vi } from 'vitest'
import { validateModule } from '../validation'
import type { Intent, PsychologyModule, Variant } from '../config'
import {
  decide, fromOpportunity, initialState, project, receipt, receive, setPaused, sourceFor, standardAppraisal,
  variantsFor, type EventKind, type MindEvent,
} from './index'
import { opportunity } from '../../runtime/opportunity'

const base: PsychologyModule = {
  format: 'ai-fairy-psychology', version: 1, id: 'trial', revision: 1, traits: {courage: 20, sensitivity: 80},
  appraisal: standardAppraisal(),
}
const event = (kind: EventKind, at = 0, extra: Partial<MindEvent> = {}): MindEvent => ({
  owner: 'alpha', kind, at, source: sourceFor(kind), phase: 'instant', eventId: kind + '-' + at, expires: at + 3000, ...extra,
})
const first = initialState(base, 'alpha')

describe('confirmed events', () => {
  test('one stimulus across windows and sources, renew and end are not new opportunities', () => {
    const op = fromOpportunity(opportunity('window', 'pet.head', 'alpha', 0, 'same', 0, 1000, 'start'))
    let {state} = receive(first, base, op, 0)
    expect(state.version).toBe(1)
    expect(receive(state, base, op, 0).state).toBe(state)
    expect(receive(state, base, {...op, source: 'house', eventId: 'new', rootId: 'same'}, 1).state).toBe(state)
    for (let at = 1; at <= 20; at++) {
      const next = receive(state, base, {...op, at, phase: 'renew', expires: at + 1000}, at)
      expect(next.trace.reason).toBe('renew')
      state = next.state
    }
    expect(state.version).toBe(1)
    expect(state.emotion.joy).toBe(15)
    const cancelled = receive(state, base, {...op, at: 21, phase: 'cancel'}, 21)
    expect(cancelled.trace.reason).toBe('cancel')
    expect(receive(cancelled.state, base, {...op, at: 22, phase: 'end'}, 22).trace.reason).toBe('inactive')
    expect(receive(state, base, {...op, at: 1300, phase: 'renew', expires: 1800}, 1300).trace.reason).toBe('inactive')
  })
  test('version, identity, timing and permissions fail closed', () => {
    const op = event('pet.head')
    const bad: Partial<MindEvent>[] = [
      {owner: 'beta'}, {source: 'clock'}, {member: 1}, {at: 1}, {expires: 0}, {expires: 3001},
      {revision: 4}, {sequence: 0}, {rootId: ''},
    ]
    for (const patch of bad) expect(receive(first, base, {...op, ...patch}, 0).state).toBe(first)
    expect(receive(first, base, op, 0, {permitted: false}).state).toBe(first)
    expect(receive(first, base, op, 0, {expectedRole: 'observer'}).state).toBe(first)
    expect(receive(first, base, op, 0, {expectedVersion: 2}).state).toBe(first)
    const other = initialState(base, 'beta')
    expect(receive(other, base, op, 0).state).toBe(other)
    expect(JSON.parse(JSON.stringify(other))).toEqual(other)
  })
  test('bounded deduplication, monotonic suspend and no backfill', () => {
    let state = first
    for (let at = 0; at < 128; at++) state = receive(state, base, event('pet.head', at), at).state
    expect(state.recent).toHaveLength(32)
    expect(receive(state, base, event('pet.head', 129), 129).trace.reason).toBe('overflow')
    expect(project(state, base, -1)).toBe(state)
    const paused = setPaused(state, base, 130, true)
    expect(receive(paused, base, event('pet.head', 131), 131).trace.reason).toBe('paused')
    const later = setPaused(paused, base, 86_400_000, false)
    expect(later.seen).toEqual([])
    expect(later.recent).toEqual([])
    expect(later.emotion.joy).toBeCloseTo(0)
    expect(later.version).toBe(state.version + 2)
  })
})

describe('independent feelings, appraisal and mood', () => {
  test('missing trust is neutral; a trusted sender reduces fear but not curiosity', () => {
    expect(validateModule(base)).toEqual([])
    const ball = event('social.ball.near')
    const neutral = receive(first, base, ball, 0)
    expect(neutral.state.emotion.fear).toBeCloseTo(50.7)
    expect(neutral.state.emotion.curiosity).toBe(30)
    expect(neutral.state.emotion.anger).toBe(0)
    expect(neutral.trace.effects[0]?.factors[2]).toMatchObject({factor: 1, input: undefined})
    expect(receive(first, base, ball, 0, {relationship: {trust: 0}}).state.emotion.fear).toBeCloseTo(50.7)
    expect(receive(first, base, ball, 0, {relationship: {trust: 100}}).state.emotion.fear).toBeCloseTo(15.21)
    const brave = initialState({...base, traits: {...base.traits, courage: 90}}, 'alpha')
    expect(receive(brave, base, ball, 0).state.emotion.fear).toBeCloseTo(23.4)
  })
  test('a real stimulus is independent of presentation, with source-specific soothing', () => {
    const a = event('social.ball.near', 0, {subject: 'b'})
    const b = event('social.ball.near', 0, {subject: 'c', eventId: 'second'})
    const one = receive(first, base, a, 0).state
    const two = receive(one, base, b, 0).state
    expect(two.emotion.fear).toBe(100)
    const soothed = receive(two, base, event('touch.soothe.confirmed', 0, {subject: 'c'}), 0).state
    const again = receive(soothed, base, event('touch.soothe.confirmed', 0, {subject: 'c', eventId: 'again'}), 0).state
    expect(again.emotion.fear).toBeCloseTo(one.emotion.fear)
  })
  test('all rules use a single previous snapshot; prioritised group, limit, and hysteresis', () => {
    const delta = (id: string, value: number, priority = 1): NonNullable<PsychologyModule['appraisal']>[number] => ({
      id, priority, on: 'pet.head', effects: [{field: 'emotion.anger', delta: value}],
    })
    const recipe: PsychologyModule = {
      ...base, response: {anger: {maxDelta: 80, enter: 60, exit: 30}},
      appraisal: [{...delta('low', 2), group: 'one'}, {...delta('high', 60, 2), group: 'one'},
        {...delta('shared', 40), all: [{field: 'emotion.anger', lte: 0}]}],
    }
    const {state, trace} = receive(first, recipe, event('pet.head'), 0)
    expect(state.emotion.anger).toBe(80)
    expect(trace.rules.map(r => r.result)).toEqual(['matched', 'exclusive', 'matched'])
    expect(trace.changes[0]).toMatchObject({requested: 100, applied: 80})
    expect(state.mood).toEqual(first.mood)
    const next = project(state, recipe, 90_000)
    expect(next.emotion.anger).toBeCloseTo(40)
    expect(next.active).toContain('anger')
    expect(next.mood.valence).toBeLessThan(0)
    const end = project(state, recipe, 180_000)
    expect(end.emotion.anger).toBeCloseTo(20)
    expect(end.active).not.toContain('anger')
    let stepped = state
    for (let i = 1; i <= 180; i++) stepped = project(stepped, recipe, i * 1000)
    expect(stepped.mood.valence).toBeCloseTo(end.mood.valence, 10)
    expect(stepped.mood.arousal).toBeCloseTo(end.mood.arousal, 10)
    expect(stepped.version).toBe(state.version)
  })
})

const variant = (actionId: Variant['actionId'], weight = 1): Variant =>
  ({actionId, weight, sourceId: 'builtin', allowFallback: true})
const idle = (id: string, weight: number): Intent => ({id, weight, on: 'pet.idle', expression: id})
const trial: PsychologyModule = {
  ...base, intents: [idle('observe', 50), idle('play', 30), {...idle('rest', 20), preference: 2, cooldownMs: 5000}],
  expressions: [
    {id: 'observe', variants: [variant('core:thinking')]}, {id: 'play', variants: [variant('core:playing')]},
    {id: 'rest', variants: [variant('core:tired')]},
  ],
}
describe('optional opportunity', () => {
  test('neutral 50:30:20 ×2, probability and quiet are separate, one draw', () => {
    const random = vi.fn(() => .3)
    const result = decide(first, trial, 'pet.idle', {chance: .4, random, silentWeight: 999})
    expect(result.candidates[2]?.conditional).toBeCloseTo(1/3)
    expect(result.candidates[2]?.probability).toBeCloseTo(2/15)
    expect(result.candidates.reduce((s, item) => s + item.probability, result.quiet)).toBeCloseTo(1)
    expect(result.chosen?.intentId).toBe('rest')
    expect(decide(first, trial, 'pet.idle', {chance: 0, random})).toMatchObject({reason: 'quiet', quiet: 1})
    expect(random).toHaveBeenCalledTimes(1)
    expect(decide(first, trial, 'pet.idle', {random: () => .4, chance: .4}).reason).toBe('quiet')
    expect(decide(first, trial, 'pet.idle', {random, silentWeight: 120, inheritedChance: .5}).chance).toBe(.25)
    expect(decide(first, trial, 'pet.idle', {random, upstreamAccepted: true, chance: 0}).chance).toBe(1)
  })
  test('same visual in two intents remains distinct, equivalent variants never inflate the parent', () => {
    const config = {...trial, expressions: [...trial.expressions!.slice(0, 2),
      {id: 'rest', variants: [variant('core:tired'), variant('core:sleep')]}]}
    expect(variantsFor(config, 'pet.idle')).toHaveLength(4)
    const one = decide(first, config, 'pet.idle', {random: () => .8})
    expect(one.candidates[2]?.conditional).toBeCloseTo(1/6)
    const duplicate = decide(first, config, 'pet.idle', {random: () => .8,
      resolve: () => ({sourceId: 'builtin', actionId: 'core:idle'})})
    expect(duplicate.candidates).toHaveLength(3)
    expect(duplicate.excluded[0]?.reason).toBe('duplicate')
    expect(duplicate.chosen?.intentId).toBe('rest')
  })
  test('unavailable top tier, zero weight, fixed weight, extreme scores and silent fallback', () => {
    const config: PsychologyModule = {...trial, intents: [
      {...idle('observe', 50), priority: 1}, idle('play', 0),
      {...idle('rest', 1), fixedWeight: 10, preference: 0, score: [{field: 'traits.courage', points: [[0, 80], [100, 80]]}]},
    ]}
    const result = decide(first, config, 'pet.idle', {random: () => .8,
      resolve: (v, i) => i.id === 'observe' ? undefined : v})
    expect(result.chosen).toMatchObject({intentId: 'rest', conditional: 1, utility: 0})
    expect(result.excluded.map(row => row.reason)).toEqual(['unavailable', 'no-expression', 'weight'])
    const random = vi.fn(() => .5)
    expect(decide(first, config, 'pet.idle', {random, resolve: () => undefined}).reason).toBe('empty')
    expect(decide(first, config, 'pet.idle', {random, temperature: 0}).reason).toBe('temperature')
    expect(random).not.toHaveBeenCalled()
    expect(decide(first, config, 'pet.idle', {random, temperature: Number.MIN_VALUE}).chosen?.conditional).toBe(1)
  })
  test('slow warm-up and repeated projections never spend a draw or invalidate a ticket', () => {
    const config: PsychologyModule = {...trial, intents: [
      {...idle('observe', 1), score: [{field: 'emotion.fear', points: [[0,0],[100,4]]}]},
      {...idle('play', 1), score: [{field: 'emotion.fear', points: [[0,2],[100,0]]}]},
    ]}
    const state = receive(first, config, event('lift.shake.confirmed'), 0).state
    const random = vi.fn(() => .5)
    const start = decide(state, config, 'pet.idle', {random})
    expect(start.candidates[0]!.conditional).toBeCloseTo(.739, 3)
    expect(start.chosen?.intentId).toBe('observe')
    for (let i = 1; i <= 100; i++) project(state, config, i)
    const end = decide(project(state, config, 30_000), config, 'pet.idle', {random})
    expect(end.candidates[0]!.conditional).toBeCloseTo(.225, 3)
    expect(end.chosen?.intentId).toBe('play')
    expect(random).toHaveBeenCalledTimes(2)
    expect(receipt(state, config, start, 110, 'playing').version).toBe(2)
  })
  test('cooldown commits on real start, result only once, stale proposals discarded', () => {
    const config: PsychologyModule = {...trial, needs: {rest: {initial: 60, recovery: 35, intents: ['rest']}}}
    const state = initialState(config, 'alpha')
    const ticket = decide(state, config, 'pet.idle', {random: () => .95, catalogRevision: 3})
    expect(receipt(state, config, ticket, 0, 'completed')).toBe(state)
    expect(receipt(state, config, ticket, 0, 'playing', {catalogRevision: 4})).toBe(state)
    expect(receipt(state, config, ticket, 3000, 'playing')).toBe(state)
    const started = receipt(state, config, ticket, 200, 'playing')
    expect(receipt(started, config, ticket, 201, 'playing')).toBe(started)
    expect(decide(started, config, 'pet.idle', {random: () => .95}).excluded[0]).toMatchObject({reason: 'cooldown'})
    const cancelled = receipt(started, config, ticket, 250, 'cancelled')
    expect(receipt(cancelled, config, ticket, 251, 'completed')).toBe(cancelled)
    expect(cancelled.needs.rest).toBe(60)
    const done = receipt(started, config, ticket, 300, 'completed')
    expect(done.needs.rest).toBe(25)
    expect(receipt(done, config, ticket, 301, 'completed')).toBe(done)
  })
})
