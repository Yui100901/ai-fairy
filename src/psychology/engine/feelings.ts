import { emotionKeys, type Appraisal, type Effect, type Emotion, type PsychologyModule } from '../config'
import { clamp, type MindContext, type MindEvent, type MindState, type Trace } from './model'
import { fields, interpolate, matches } from './fields'

export const halfLifeMs: Record<Emotion, number> = {
  joy: 60_000, sadness: 180_000, anger: 90_000, fear: 15_000, surprise: 3_000,
  curiosity: 45_000, affection: 90_000, jealousy: 120_000, embarrassment: 45_000, boredom: 90_000,
}
const moodWeights: Record<Emotion, [number, number]> = {
  joy: [.22, .1], sadness: [-.14, -.06], anger: [-.14, .15], fear: [-.14, .15], surprise: [0, .15],
  curiosity: [.08, .09], affection: [.12, -.04], jealousy: [-.04, .06],
  embarrassment: [-.05, .04], boredom: [-.07, -.1],
}

export function activeFeelings(config: PsychologyModule, state: Pick<MindState, 'emotion' | 'active'>) {
  return emotionKeys.filter(key => {
    const response = config.response?.[key]
    const enter = response?.enter ?? 50
    const exit = response?.exit ?? Math.min(30, enter)
    return state.active.includes(key) ? state.emotion[key] > exit : state.emotion[key] >= enter
  })
}

export function relax(state: MindState, config: PsychologyModule, ms: number) {
  const emotion = {...state.emotion}
  const origins = state.origins.map(row => ({key: row.key, effects: {...row.effects}}))
  const moodRate = Math.LN2 / (config.mood?.halfLifeMs ?? 300_000)
  const slow = Math.exp(-ms * moodRate)
  let valence = state.mood.valence * slow
  let arousal = (state.mood.arousal - 20) * slow + 20
  for (const key of emotionKeys) {
    const response = config.response?.[key]
    const baseline = response?.baseline ?? 0
    const offset = emotion[key] - baseline
    const rate = Math.LN2 / (response?.halfLifeMs ?? halfLifeMs[key])
    const decay = Math.exp(-ms * rate)
    emotion[key] = baseline + offset * decay
    for (const row of origins) {
      if (row.effects[key] === undefined) continue
      row.effects[key] *= decay
      if (Math.abs(row.effects[key]) < 1e-6) delete row.effects[key]
    }
    // Exact convolution of each decaying offset with a slower low-pass
    // filter. The equal-rate limit avoids 0/0 for matching half-lives.
    const kernel = Math.abs(moodRate - rate) < 1e-12
      ? ms * moodRate * slow : moodRate * (decay - slow) / (moodRate - rate)
    const [v, a] = moodWeights[key]
    valence += v * offset * kernel
    arousal += a * offset * kernel
  }
  return {
    emotion, active: activeFeelings(config, {emotion, active: state.active}),
    origins: origins.filter(row => Object.keys(row.effects).length),
    mood: {valence: clamp(valence, -100), arousal: clamp(arousal)},
  }
}

// Every condition and curve reads the same pre-stimulus snapshot.
export function appraise(state: MindState, config: PsychologyModule, event: MindEvent, context: MindContext, trace: Trace) {
  const read = fields(state, context)
  const rules = config.appraisal?.filter(r => r.on === event.kind)
    .sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0))
  const covered = new Set<string>()
  const deltas = new Map<Emotion, number>()
  for (const rule of rules ?? []) {
    const result = !matches(rule, read) ? 'condition' : rule.group && covered.has(rule.group) ? 'exclusive' : 'matched'
    trace.rules.push({id: rule.id, result})
    if (result !== 'matched') continue
    if (rule.group) covered.add(rule.group)
    for (const effect of rule.effects) {
      const key = emotionKeys.find(k => effect.field === 'emotion.' + k)
      if (!key) continue
      const factors = (effect.multiply ?? []).map(curve => {
        const input = read(curve.field)
        return {field: curve.field, input, factor: interpolate(curve, input, 1)}
      })
      const delta = factors.reduce((value, term) => value * term.factor, effect.delta)
      trace.effects.push({id: rule.id, field: effect.field, delta, factors})
      deltas.set(key, (deltas.get(key) ?? 0) + delta)
    }
  }
  const emotion = {...state.emotion}
  // A round or observed partner identifies what can be soothed. Never
  // consume another partner's fear when a proven contribution is missing.
  const keyOfOrigin = event.sessionId ? 's:' + event.sessionId : event.subject ? 'p:' + event.subject : 'self'
  const previous = state.origins.find(row => row.key === keyOfOrigin)
  const effects = {...previous?.effects}
  const origins = state.origins.filter(row => row.key !== keyOfOrigin)
  const repeated = event.kind !== 'touch.soothe.confirmed'
    ? state.recent.filter(row => row.kind === event.kind && row.subject === event.subject && state.at - row.at < 2000).length : 0
  for (const [key, requested] of deltas) {
    const before = emotion[key]
    const cap = config.response?.[key]?.maxDelta ?? 100
    const available = effects[key] ?? 0
    const limited = clamp(requested / (1 + repeated), -Math.min(available, cap), cap)
    const after = clamp(before + limited)
    const applied = after - before
    emotion[key] = after
    if (available + applied > 1e-6) effects[key] = available + applied
    else delete effects[key]
    trace.changes.push({key, before, requested, applied, after})
  }
  if (Object.keys(effects).length) origins.push({key: keyOfOrigin, effects})
  return {...state, emotion, origins: origins.slice(-32), active: activeFeelings(config, {emotion, active: state.active})}
}

export function standardAppraisal(): Appraisal[] {
  const fear: Effect = {
    field: 'emotion.fear', delta: 30,
    multiply: [
      {field: 'traits.courage', points: [[0, 1.5], [100, .5]]},
      {field: 'traits.sensitivity', points: [[0, .5], [100, 1.5]]},
      {field: 'relationship.trust', points: [[0, 1], [100, .3]]},
    ],
  }
  const effect = (name: Emotion, delta: number) => ({field: 'emotion.' + name, delta})
  return [
    {id: 'work-start', on:'work.started', effects:[effect('curiosity', 8)]},
    {id: 'work-done', on:'work.completed', effects:[effect('joy', 16)]},
    {id: 'work-failure', on:'work.failed', effects:[
      {...effect('sadness', 16), multiply:[{field:'traits.sensitivity',points:[[0,.5],[100,1.5]]}]},
    ]},
    {id: 'chat-reply', on:'chat.replied', effects:[effect('affection', 6)]},
    {id: 'pat', on: 'pet.head', effects: [effect('joy', 15), effect('affection', 12)]},
    {id: 'poke', on: 'touch.poke.confirmed', effects: [
      {...effect('anger', 10), multiply: [{field: 'traits.sensitivity', points: [[0, .5], [100, 1.5]]}]},
      effect('surprise', 12),
    ]},
    {id: 'soothe', on: 'touch.soothe.confirmed', effects: [
      effect('anger', -50), effect('fear', -35), effect('jealousy', -45), effect('affection', 15),
    ]},
    {id: 'shake', on: 'lift.shake.confirmed', effects: [fear, effect('surprise', 35)]},
    {id: 'gentle', on: 'lift.release.gentle', effects: [effect('fear', -10), effect('joy', 5)]},
    {id: 'ball', on: 'social.ball.near', effects: [fear, effect('curiosity', 30)]},
    {id: 'threat', on: 'social.threat.started', effects: [fear, effect('surprise', 40)]},
    {id: 'watch', on: 'social.watch.started', effects: [effect('jealousy', 18)]},
    {id: 'cooperate', on: 'social.cooperation.completed', effects: [effect('joy', 22), effect('affection', 15)]},
    {id: 'comfort', on: 'social.comfort.completed', effects: [effect('fear', -30), effect('affection', 12)]},
  ]
}
