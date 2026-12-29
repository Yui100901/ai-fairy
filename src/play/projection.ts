import { invoke, isTauri } from '@tauri-apps/api/core'
import type { ActionId, ActionLibrary, Segment, Step } from '../appearance/actionProtocol'

export interface Material { variants: Record<string, number>; contacts: [ActionId, string][] }
export interface Projection { order: number[]; segments: Segment[]; substitute: boolean }

function segments(library: ActionLibrary, action: ActionId, n: number): Segment[] {
  const group = library.composites.find(c => c.id === action)
  if (group && group.slots === n) return group.segments
  const atom = library.atoms.find(a => a.id === action)
  if (!atom || (atom.requiredSlots ?? 1) !== 1 || (n > 1 && !atom.broadcast)) throw new Error('出场人数与动作要求不符')
  return [{ id: 'single', startMs: 0, durationMs: atom.durationMs,
    steps: Array.from({ length: n }, (_, slot) => ({
      id: 'actor' + slot, kind: 'body', atMs: 0, durationMs: atom.durationMs, action, slot,
    })) }]
}

const supported = new Set(['body', 'dialogue', 'prop'])

// Browser-only mirror of timeline::preview for the built-in catalog. It has
// no filesystem, window, host command, sound or live scheduling capabilities.
export function browserProjection(library: ActionLibrary, action: ActionId, materials: Material[]): Projection {
  const n = materials.length
  if (n < 1 || n > 3) throw new Error('请选择一至三只精灵')
  const parts = segments(library, action, n)
  const atoms = new Map(library.atoms.map(a => [a.id, a]))
  const permutations = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]]
  let best: Projection | undefined
  let min = Infinity
  for (const indices of permutations) {
    if (indices.some((actor, i) => i >= n && i !== actor)) continue
    const order = indices.slice(0, n)
    let changes = 0
    let failed = false
    function resolve(step: Step): Step[] {
      if (step.kind === 'prop' && step.slot === undefined && !step.action) return [step]
      const actor = step.slot === undefined ? undefined : materials[order[step.slot]!]
      if (actor && supported.has(step.kind)) {
        if (!step.action && step.kind !== 'body') return [step]
        let id = step.action
        const seen = new Set<string>()
        while (id && !seen.has(id)) {
          seen.add(id)
          const atom = atoms.get(id)
          if (!atom) break
          if (actor.variants[id] && atom.capabilities?.every(c => supported.has(c)) !== false &&
            (!step.marker || (atom.markers.some(m => m.id === step.marker) &&
              actor.contacts.some(([a, m]) => a === id && m === step.marker)))) {
            if (id !== step.action) changes++
            return [{ ...step, action: id }]
          }
          id = atom.fallback
        }
      }
      if (!step.optional) failed = true
      changes++
      return []
    }
    const projected = parts.map(part => ({ ...part, steps: part.steps.flatMap(resolve) }))
    const used = new Set(projected.flatMap(p => p.steps.map(s => s.slot)).filter(s => s !== undefined))
    if (failed || used.size !== n || projected.some(p => !p.steps.some(s => s.slot !== undefined))) continue
    if (changes < min) {
      best = { order, segments: projected, substitute: changes > 0 }
      min = changes
      if (!changes) break
    }
  }
  if (!best) throw new Error('当前角色缺少所需动作、接点或能力')
  return best
}

export function project(library: ActionLibrary, action: ActionId, materials: Material[]): Promise<Projection> {
  if (isTauri()) return invoke('inspect_action', { library, action, materials })
  return Promise.resolve(browserProjection(library, action, materials))
}
