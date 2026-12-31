import { expect, test } from 'vitest'
import type { PsychologyModule } from '../config'
import comfort from '../../../schemas/psychology/comfort.json'
import { validateModule } from '../validation'
import {
  clearHabits, decide, demand, emptyDevelopment, grow, habitValue, initialState, memoryFor,
  nextThresholdMs, observeCue, project, receipt, receive, resetGrowth, setPaused,
  type Evidence, type ObserverHost, type PublicCue, type Recent,
} from './index'

const minute = 60_000
const day = minute * 1440
const recipe: PsychologyModule = {
  format: 'ai-fairy-psychology', version: 1, revision: 1, id: 'life',
  needs: {
    rest: {initial: 20, perMinute: 2, enter: 70, exit: 35, intents: ['nap'], recoveryPerMinute: 10, recovery: 30},
    social: {perMinute: 1}, attention: {perMinute: 1}, food: {enabled: false},
    play: {initial: 80, recovery: 5, dailyLimit: 1, intents: ['play']},
  },
  intents: [
    {id: 'nap', expression: 'shared', on: 'pet.idle', weight: 1},
    {id: 'play', expression: 'shared', on: 'pet.idle', weight: 1},
  ],
  expressions: [{id: 'shared', variants: [{sourceId:'builtin', actionId:'core:idle', weight:1, allowFallback:false}]}],
  development: [{id: 'social', on:'social.cooperation.completed', trait:'extraversion', step:1, limit:15,
    minDays:3, minPartners:2, minSessions:5, halfLifeMs:10*day}],
}
const initial = initialState(recipe, 'alpha')

test('available time only, sleep counted exactly once and hysteresis', () => {
  expect(validateModule(recipe)).toEqual([])
  expect(nextThresholdMs(initial, recipe, 'rest')).toBe(25 * minute)
  const awake = project(initial, recipe, 25 * minute)
  expect(awake.needs.rest).toBe(70)
  expect(awake.urgent).toContain('rest')
  const ticket = decide(awake, recipe, 'pet.idle', {random: () => 0})
  const start = receipt(awake, recipe, ticket, awake.at, 'playing', {durationMs: 10 * minute})
  const nap = project(start, recipe, 28 * minute, 'sleep')
  expect(nap.needs.rest).toBe(40)
  expect(nap.urgent).toContain('rest')
  expect(receipt(nap, recipe, ticket, nap.at, 'completed').needs.rest).toBe(40)
  const wake = project(nap, recipe, 29 * minute, 'sleep')
  expect(wake.urgent).not.toContain('rest')
  const pause = setPaused(wake, recipe, wake.at, true)
  expect(setPaused(pause, recipe, day, false).needs.rest).toBe(30)
  expect(project(initial, recipe, day, 'offline').needs.rest).toBe(20)
  const partial = project(initial, recipe, 24 * minute)
  expect(project(partial, recipe, 25 * minute).needs.rest).toBe(awake.needs.rest)
})

test('trait-dependent demand, rewards only after confirmation, daily limit and zero overrides', () => {
  const solo = {...initial, traits: {...initial.traits, attachment: 0, extraversion: 100}}
  const next = project(solo, recipe, 10 * minute)
  expect(next.needs).toMatchObject({social: 15, attention: 5})
  expect(next.needs.food).toBeUndefined()
  const ticket = decide(next, recipe, 'pet.idle', {random: () => .99})
  const started = receipt(next, recipe, ticket, next.at, 'playing')
  const completed = receipt(started, recipe, ticket, next.at, 'completed')
  expect(completed.needs.play).toBe(75)
  expect(demand(completed, recipe, 'play')[0]?.blocked).toBe('daily-limit')
  expect(demand(project(completed, recipe, day), recipe, 'play')[0]?.blocked).toBeUndefined()
  expect(decide(next, recipe, 'pet.idle', {random: () => .2, chance: 0}).chosen).toBeUndefined()
})

test('memory is scoped to a directed partner, a matching role, a bounded age and unique causes', () => {
  const state = receive(initial, recipe, {kind: 'social.threat.started', owner: 'alpha',
    eventId: 'source', role: 'responder', subject: 'beta', source: 'social', phase: 'instant', at: 1, expires: 2000}, 1).state
  const one = memoryFor(state, 'beta', {enabled: true, role: 'responder'})
  expect(one.memory.threat).toBe(100)
  expect(memoryFor(state, 'beta', {enabled: true, rootId: 'source'}).memory).toEqual({})
  expect(memoryFor(state, 'beta', {enabled: true, role: 'initiator'}).memory).toEqual({})
  expect(memoryFor(state, 'beta', {enabled: true, paused: true}).matches).toEqual([])
  expect(memoryFor(state, 'gamma', {enabled: true}).matches).toEqual([])
  expect(memoryFor(project(state, recipe, 121_000), 'beta', {enabled: true}).memory).toEqual({})
  const row: Recent = {kind:'social.cooperation.completed', rootId:'coop', result:'completed', at: day, expires: day*2,
    subject:'beta', role:'responder', salience: .8}
  const options = {enabled:true, persistent:[row,row], unixNow: day + minute}
  expect(memoryFor(state,'beta',options).memory.cooperation).toBe(40)
  expect(memoryFor(state,'beta',{...options, enabled:false}).memory).toEqual({})
  expect(memoryFor(state,'beta',{...options, unixNow: undefined}).memory.cooperation).toBeUndefined()
  expect(JSON.stringify(memoryFor(state,'beta',options))).not.toContain('beta')
})

test('one visible observer, private acceptance direction, no echo, no fake completion', () => {
  const rule = (comfort as PsychologyModule).social![0]!
  const cue: PublicCue = {kind:rule.on, at:20, rootId:'root', actor:'a', guest:'b', confirmed:true, hops:0, intensity:50}
  const host: ObserverHost = {now:100, helper:'c', guestTraits:initial.traits,
    helperTraits:{...initial.traits, friendliness:80}, trustToHelper:75, sameScreen:true,
    visible:true, near:true, permitted:true, eligible:true, programReady:true}
  expect(observeCue(rule,cue,host)).toMatchObject({program:'comfort-in-place', expires:120020})
  for (const patch of [{helper:'a'}, {now:120020}, {trustToHelper:59}, {trustToHelper:undefined}, {lastAt:1},
    {programReady:false}, {near:false}, {seen:['root']}, {distanceFactor:.4}, {eligible:false}, {sameScreen:false}]) {
    expect(observeCue(rule,cue,{...host,...patch}).program).toBeUndefined()
  }
  expect(observeCue(rule,{...cue,hops:1},host).reason).toBe('echo')
  expect(observeCue(rule,{...cue,confirmed:false},host).reason).toBe('unconfirmed')
})

test('habit evidence is independent per original and permanent growth requires diverse days and partners', () => {
  const event: Evidence = {owner:'alpha', subject:'beta', day:1, sequence:1, at:day, kind:'social.cooperation.completed', completed:true}
  const enabled = {mode:'enabled' as const, permitted:true}
  let state = emptyDevelopment('alpha')
  for (let i = 0; i < 100; i++) state = grow(state, recipe, event, enabled)
  expect(state.habits[0]?.sessions).toBe(1)
  expect(habitValue(state.habits[0]!, 11 * day, 10 * day)).toBe(5)
  for (let i = 2; i <= 5; i++) {
    const today = Math.ceil(i / 2)
    state = grow(state, recipe, {...event, day:today, at:today * day, sequence:i, subject:i%2 ? 'beta':'gamma'}, enabled)
    expect(state.offsets.extraversion ?? 0).toBe(i === 5 ? 1 : 0)
  }
  const sameDay = grow(state, recipe, {...event,day:3,at:day*3,sequence:6}, enabled)
  expect(sameDay.offsets.extraversion).toBe(1)
  const locked = grow(sameDay, recipe, {...event, day:4, at:day*4, sequence:7}, {...enabled,locked:['extraversion']})
  expect(locked.offsets.extraversion).toBe(1)
  const cleared = clearHabits(locked, 'beta')
  expect(JSON.stringify(cleared)).not.toContain('beta')
  expect(grow(cleared, recipe, event, enabled)).toBe(cleared)
  const off = grow(cleared, recipe, {...event,day:5,at:day*5,sequence:8}, {...enabled,mode:'off'})
  expect(off.habits).toEqual(cleared.habits)
  expect(resetGrowth(off,'extraversion').offsets).toEqual({})
  expect(grow(emptyDevelopment('beta'),recipe,event,enabled).habits).toEqual([])
  for (let i = 4; i <= 24; i++) {
    state = grow(state, recipe, {...event, day:i, at:day*i, sequence:i+10}, enabled)
  }
  expect(state.offsets.extraversion).toBe(15)
})
