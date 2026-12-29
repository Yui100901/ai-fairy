import {
  LEGACY_ACTION_ALIASES, validateActionLibrary,
  type ActionId, type AtomicAction, type CompositeAction, type Step,
} from '../appearance/actionProtocol'
import type { Plan } from '../appearance/pack'
import library from './starMail.json'
import captions from './starMailLines.json'

export interface Score {
  title: string
  duration: number
  steps: Step[]
  lines: Readonly<Record<string, string>>
  /** Render keys in cast order, keyed by the originally requested atom. */
  actions: ReadonlyMap<ActionId, string>[]
  sourceId?: string
  sources?: ReadonlyMap<ActionId, string>
  plans?: ReadonlyMap<ActionId, Plan>[]
  atoms?: ReadonlyMap<ActionId, AtomicAction>
  /** Original cast index for each role when inspection swaps actors. */
  order?: number[]
  seekable?: boolean
}

const checked = validateActionLibrary(library)
if (!checked.ok) throw new Error(checked.diagnostics[0]?.message)
export const starMail = checked.value
export const legacyKeys = new Map(Object.entries(LEGACY_ACTION_ALIASES).map(([name, id]) => [id, name]))

// A rehearsal has no external events. Follow the default edge only, never
// play all mutually exclusive branches together or invoke a host command.
export function rehearsal(action: CompositeAction, actions: Score['actions'],
  lines: Score['lines'] = {}): Score {
  const steps: Step[] = []
  let duration = 0
  const visited = new Set<string>()
  let part = action.segments[0]
  while (part && !visited.has(part.id)) {
    visited.add(part.id)
    duration = part.startMs + part.durationMs
    for (const step of part.steps) {
      const length = Math.min(step.durationMs, part.durationMs - step.atMs)
      if (length > 0 && ['body', 'dialogue', 'prop'].includes(step.kind)) {
        steps.push({ ...step, atMs: part.startMs + step.atMs, durationMs: length })
      }
    }
    const target = part.next?.find(edge => !edge.when)?.id
    part = action.segments.find(s => s.id === target)
  }
  return { title: action.name, duration, steps, actions, lines }
}

export function mailScore(action: CompositeAction, packs: boolean[]): Score {
  return rehearsal(action, packs.map(pack => new Map(starMail.atoms.map(atom =>
    [atom.id, legacyKeys.get((!pack && atom.fallback) || atom.id)!]))), captions)
}

export function sample(score: Score, ms: number) {
  const active = score.steps.filter(s => s.atMs <= ms && ms < s.atMs + s.durationMs)
  const roles = score.actions.map((bindings, slot) => {
    const body = active.find(s => s.slot === slot && s.kind === 'body')
    const line = active.find(s => s.slot === slot && s.kind === 'dialogue')
    return {
      action: body?.action && bindings.get(body.action) || 'idle',
      message: line && (line.text ?? score.lines[line.id]) || '',
      body,
    }
  })
  const prop = active.find(s => s.kind === 'prop')
  if (!prop) return { roles }
  const t = (ms - prop.atMs) / prop.durationMs
  const owners = score.steps.filter(s => s.kind === 'prop' && s.slot !== undefined)
  const from = prop.slot ?? owners.find(s => s.atMs + s.durationMs === prop.atMs)?.slot ?? 0
  const to = prop.slot ?? owners.find(s => s.atMs === prop.atMs + prop.durationMs)?.slot ?? roles.length - 1
  const x = (from + .5 + (to - from) * t) / roles.length
  return { roles, prop: { id: prop.prop ?? prop.id, x, lift: from === to || prop.route === 'line' ? 0 : 4 * t * (1 - t) } }
}
