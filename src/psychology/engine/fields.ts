import type { Condition, Conditions, Curve } from '../config'
import type { MindContext, MindState } from './model'

export type ReadField = (field: string) => number | undefined

// Only registered numeric fields cross the simulation boundary.
export function fields(state: MindState, context: MindContext): ReadField {
  const domains: Record<string, object | undefined> = {
    traits: state.traits, mood: state.mood, emotion: state.emotion, needs: state.needs,
    relationship: context.relationship, memory: context.memory,
    cue: { intensity: context.intensity },
  }
  return field => {
    const [domain, key, invalid] = field.split('.')
    if (!domain || !key || invalid !== undefined || !Object.hasOwn(domains, domain)) return
    const values = domains[domain]
    if (!values || !Object.hasOwn(values, key)) return
    const value: unknown = values[key as keyof typeof values]
    return typeof value === 'number' && Number.isFinite(value) ? value : undefined
  }
}
export function matches(rule: Conditions, read: ReadField): boolean {
  function match(term: Condition) {
    const value = read(term.field)
    if (value === undefined) return term.missing === 'ignore'
    return (term.gte === undefined || value >= term.gte) && (term.lte === undefined || value <= term.lte)
  }
  return (rule.all?.every(match) ?? true) && (rule.any?.some(match) ?? true)
}
export function interpolate(curve: Curve, input: number | undefined, neutral: number) {
  const points = curve.points
  if (input === undefined || !points.length) return neutral
  let [x, y] = points[0]!
  if (input <= x) return y
  for (const [nextX, nextY] of points.slice(1)) {
    if (input <= nextX) return y + (input - x) * (nextY - y) / (nextX - x)
    x = nextX
    y = nextY
  }
  return y
}
