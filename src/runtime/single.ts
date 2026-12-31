import { branchTarget, type TimedChoice, type PropReceipt } from '../appearance/actionProtocol'
import { ACTION_ID, LEGACY_ACTION_ALIASES, type ActionId, type Step } from '../appearance/actionProtocol'
import type { CatalogItem } from '../appearance/catalog'
import { displayOrder, modelChoices } from '../appearance/model3d'
import { resolveAction } from '../appearance/pack'
import type { Visual } from '../profiles/model'

const source = /^[a-zA-Z0-9_-](?:[.a-zA-Z0-9_-]{0,62}[a-zA-Z0-9_-])?$/
export type ActionRef = `${string}/${ActionId}`
export function reference(item: Pick<CatalogItem, 'sourceId' | 'actionId'>): ActionRef {
  return `${item.sourceId}/${item.actionId}`
}
export function validReference(key: string): key is ActionRef {
  const parts = key.split('/')
  return parts.length === 2 && source.test(parts[0]!) && ACTION_ID.test(parts[1]!)
}
export function permitted(item: CatalogItem, entry: 'shortcut' | 'rule') {
  if (item.reason || !item.entries.includes(entry) || item.slots !== 1 || !validReference(reference(item))) return false
  if (item.kind === 'atom') return item.atom?.id === item.actionId && (item.atom.requiredSlots ?? 1) === 1
  return item.kind === 'composite' && item.composite?.id === item.actionId && item.composite.slots === 1
}
export type SingleProp = { kind: NonNullable<Step['prop']>; at: number; duration: number }
function propKind(value: unknown): value is SingleProp['kind'] {
  return value === 'cookie' || value === 'star' || value === 'plane'
}
export function validProp(value: unknown): value is SingleProp {
  if (!value || typeof value !== 'object') return false
  const v = value as SingleProp
  return propKind(v.kind) && Number.isSafeInteger(v.at) && v.at >= 0 &&
    Number.isSafeInteger(v.duration) && v.duration > 0 && v.at + v.duration <= 60_000
}
export interface Beat {
  prop?: SingleProp
  at: number
  action: ActionId
  message?: string
}
// The renderer still has to verify the hit against the painted frame. A
// missing body (including an idle gap) cannot expose a prop target.
export function receiptAt(choice: TimedChoice | undefined, elapsed: number, body?: ActionId) {
  const r = choice?.receive
  if (choice && r && r.action === body && elapsed >= choice.atMs && elapsed < choice.atMs + choice.durationMs &&
    elapsed >= r.atMs && elapsed < r.atMs + r.durationMs) return r
}
export type SingleInput = { near: true } | { answer: string | null } | { receive: string }
export interface SingleSequence {
  sourceId: string
  actionId: ActionId
  duration: number
  substitute: boolean
  beats: Beat[]
  path?: { id: string; start: number; end: number; choice?: TimedChoice }[]
  receipt?: (elapsed: number) => PropReceipt | undefined
  respond?: (segment: string, elapsed: number, input: SingleInput) => SingleSequence | undefined
}

function track(item: CatalogItem, seed?: number, answers = new Map<string, string | null>(), near = new Set<string>()) {
  const path: NonNullable<SingleSequence['path']> = []
  const steps: Step[] = []
  const props: Step[] = []
  let duration = 0
  if (item.atom) {
    duration = item.atom.durationMs
    if (item.atom.capabilities?.some(c => c !== 'body')) throw new Error('需要其他舞台能力')
    steps.push({ id: 'single', atMs: 0, durationMs: duration, slot: 0, kind: 'body', action: item.actionId })
  } else if (item.composite) {
    const { segments } = item.composite
    const visited = new Set<string>()
    let segment = segments[0]
    while (segment) {
      if (visited.has(segment.id) || segment.startMs < duration) throw new Error('无效的动作时间线')
      visited.add(segment.id)
      duration = segment.startMs + segment.durationMs
      for (const s of segment.steps) {
        const prop = s.kind === 'prop' && propKind(s.prop ?? s.id)
        if (s.slot !== 0 || (s.kind !== 'body' && s.kind !== 'dialogue' && !prop)) {
          if (s.optional) continue
          throw new Error('需要多人或舞台能力')
        }
        const length = Math.min(s.durationMs, segment.durationMs - s.atMs)
        if (length > 0) (prop ? props : steps).push({ ...s, atMs: segment.startMs + s.atMs, durationMs: length })
      }
      path.push({ id: segment.id, start: segment.startMs, end: duration, choice: segment.choice })
      const target = seed === undefined ? segment.next?.find(t => !t.when)?.id :
        branchTarget(segment, segments.indexOf(segment), seed, answers.get(segment.id) ?? undefined, near.has(segment.id))
      segment = segments.find(s => s.id === target)
    }
  }
  if (!duration || duration > 60_000 || !steps.some(s => s.kind === 'body' && s.action)) throw new Error('没有单宠动作')
  // A single surface can hold one object. Never let an optional ornament
  // hide a required one or make the original actor lose its body track.
  const accepted: Step[] = []
  for (const prop of props.sort((a, b) => Number(!!a.optional) - Number(!!b.optional))) {
    if (accepted.some(s => s.atMs < prop.atMs + prop.durationMs && prop.atMs < s.atMs + s.durationMs)) {
      if (prop.optional) continue
      throw new Error('单宠道具时间重叠')
    }
    accepted.push(prop)
  }
  return { duration, steps: steps.concat(accepted), path }
}

export type SingleResolver = (pet: Visual, sourceId: string, id: ActionId) => Promise<ActionId | undefined>
const standard = new Set(Object.values(LEGACY_ACTION_ALIASES).filter(id => id.startsWith('core:')))
export async function resolveSingle(pet: Visual, sourceId: string, id: ActionId, revision?: number) {
  if (!pet.packId) return standard.has(id) ? id : undefined
  const plan = await resolveAction(pet.packId, id, { petId: pet.id, sourceId })
  if (revision != null && plan.catalogRevision !== revision) return
  const mode = displayOrder(plan, pet.packId, pet.modelSettings ?? undefined)[0]
  if (mode === '3d' && plan.model && plan.modelBinding) {
    const actual = modelChoices(plan.model, plan.modelBinding, pet.modelSettings ?? undefined)?.action
    return actual && ACTION_ID.test(actual) ? actual as ActionId : undefined
  }
  return mode === '2d' && plan.candidates.length && ACTION_ID.test(plan.resolvedAction)
    ? plan.resolvedAction as ActionId : undefined
}

// Only one actor's body, text and held prop reach a floating surface.
// Resolve each distinct atom once before entering the first beat.
export async function prepareSingle(item: CatalogItem, pet: Visual, entry: 'rule' | 'shortcut',
  allowFallback = false, resolve: SingleResolver = resolveSingle): Promise<SingleSequence> {
  if (!permitted(item, entry)) throw new Error('动作入口已停用')
  const interactive = entry === 'shortcut' && item.composite?.segments.some(s => s.choice || s.next?.some(e => e.when?.startsWith('v1:')))
  const seed = interactive ? Math.floor(Math.random() * 0x100000000) : undefined
  const answers = new Map<string, string | null>()
  const near = new Set<string>()
  const initial = track(item, seed)
  // Preflight every body before offering any answer. The receiver cannot
  // fetch a missing branch from the publisher.
  const candidates = interactive ? item.composite!.segments.flatMap(part => part.steps) : initial.steps
  const keys = new Map<ActionId, ActionId>()
  let substitute = false
  for (const s of candidates) {
    if (s.kind !== 'body') continue
    if (!s.action || !ACTION_ID.test(s.action)) throw new Error('无效的动作编号')
    if (keys.has(s.action)) continue
    let actual = await resolve(pet, item.sourceId, s.action)
    if (!actual && allowFallback && item.atom?.fallback) actual = await resolve(pet, item.sourceId, item.atom.fallback)
    if (!actual || (!allowFallback && actual !== s.action)) throw new Error('当前形象缺少动作素材')
    if (actual !== s.action) substitute = true
    keys.set(s.action, actual)
  }
  function compose({ duration, steps, path }: ReturnType<typeof track>): SingleSequence {
    const times = new Set([0, ...steps.flatMap(s => [s.atMs, s.atMs + s.durationMs])])
    for (const part of path) {
      times.add(part.start)
      if (part.choice) {
        times.add(part.start + part.choice.atMs)
        times.add(part.start + part.choice.atMs + part.choice.durationMs)
        const receipt = part.choice.receive
        if (receipt) {
          times.add(part.start + receipt.atMs)
          times.add(part.start + receipt.atMs + receipt.durationMs)
        }
      }
    }
    const beats = [...times].filter(t => t < duration).sort((a, b) => a - b).map(at => {
      const current = steps.filter(s => s.atMs <= at && at < s.atMs + s.durationMs)
      const body = current.find(s => s.kind === 'body')
      const line = current.find(s => s.kind === 'dialogue')
      const toy = current.find(s => s.kind === 'prop')
      const symbol = toy?.prop ?? toy?.id
      const prop = toy && propKind(symbol) ? { kind: symbol, at: toy.atMs, duration: toy.durationMs } : undefined
      return { at, prop, action: body?.action && keys.get(body.action) || 'core:idle' as const, message: line?.text }
    })
    const result: SingleSequence = { sourceId: item.sourceId, actionId: keys.get(item.actionId) ?? item.actionId, duration, substitute, beats }
    if (!interactive) return result
    result.path = path.map(p => answers.has(p.id) ? { ...p, choice: undefined } : p)
    const receipt = (elapsed: number) => {
      const part = path.find(p => elapsed >= p.start && elapsed < p.end)
      if (!part || answers.has(part.id)) return
      const body = steps.find(s => s.kind === 'body' && s.atMs <= elapsed && elapsed < s.atMs + s.durationMs)?.action
      if (body && keys.get(body) === body) return receiptAt(part.choice, elapsed - part.start, body)
    }
    result.receipt = receipt
    result.respond = (id, elapsed, input) => {
      const part = path.find(p => p.id === id)
      if (!part || elapsed < part.start || elapsed >= part.end) return
      if ('near' in input) {
        if (near.has(id)) return
        near.add(id)
      } else {
        const q = part.choice
        if (!q || answers.has(id) || elapsed < part.start + q.atMs || elapsed >= part.start + q.atMs + q.durationMs) return
        if ('receive' in input && input.receive !== receipt(elapsed)?.hotspot) return
        const answer = 'answer' in input ? input.answer : q.receive?.option
        if (answer === undefined || (answer !== null && !q.options.some(o => o.id === answer))) return
        answers.set(id, answer)
      }
      return compose(track(item, seed, answers, near))
    }
    return result
  }
  return compose(initial)
}

export function beatAt(sequence: SingleSequence, elapsed: number) {
  if (elapsed < 0 || elapsed >= sequence.duration) return
  const next = sequence.beats.findIndex(b => b.at > elapsed)
  const current = sequence.beats[(next < 0 ? sequence.beats.length : next) - 1]
  return current && { ...current, next: sequence.beats[next]?.at ?? sequence.duration }
}
