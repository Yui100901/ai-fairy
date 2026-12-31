import definitions from './interactionCatalog.json' with { type: 'json' }
import type { ActionId, AtomicAction } from './actionProtocol'

export type InteractionId = `interaction:${string}`
export interface Interaction {
  key: string
  id: InteractionId
  name: string
  group: 'edge' | 'flight' | 'ledge' | 'hold' | 'mood' | 'nap'
  directional: boolean
  mode: 'once' | 'hold' | 'loop'
  enter: string
  exit: string
  guide: string
  anchor: string
  frames: number
  fps: number
  fallback: ActionId
  durationMs: number
}

// Only registered variants may turn a physical event into an action. Left/right
// name the screen edge for peeking and the travel direction for movement.
export const interactions: readonly Interaction[] = definitions.map(row =>
  Object.freeze({ ...row, id: 'interaction:' + row.key } as Interaction))
const lookup = new Map<string, Interaction>()
export const interactionAtoms: AtomicAction[] = []
for (const row of interactions) {
  const { id, name, durationMs, fallback } = row
  const base: AtomicAction = { id, name, durationMs, fallback, tags: ['互动'], entries: ['demo'], markers: [] }
  lookup.set(row.key, row)
  interactionAtoms.push(base)
  if (row.directional) {
    for (const side of ['left', 'right'] as const) {
      lookup.set(row.key + '-' + side, row)
      interactionAtoms.push({ ...base, id: `${id}-${side}`, name: name + (side === 'left' ? ' · 左' : ' · 右'), fallback: id })
    }
  }
}

export function interactionFor(action: string): Interaction | undefined {
  return lookup.get(action.replace(/^interaction:/, ''))
}

export function interactionId(key: string, side?: 'left' | 'right'): InteractionId {
  const row = interactionFor(key)
  if (!row) throw new Error('未注册的互动动作 ' + key)
  return side && row.directional ? `${row.id}-${side}` : row.id
}
