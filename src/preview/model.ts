import type { DrawFairyProps } from '../appearance/drawFairy'

export type Builtin = DrawFairyProps['appearance']
export type Provider = Builtin | 'unbound'
export type PetId = string
export function isBuiltin(id: unknown): id is Builtin {
  return id === 'codex' || id === 'antigravity' || id === 'dsh'
}
export function isPetId(id: unknown): id is PetId {
  return isBuiltin(id) || (typeof id === 'string' && /^pet-[0-9a-f]{32}$/.test(id))
}
export const pets = [
  { id: 'codex', name: '小白', app: 'Codex' },
  { id: 'antigravity', name: '星星', app: 'Antigravity' },
] as const satisfies ReadonlyArray<{ id: Builtin; name: string; app: string }>
export interface Pet { id: PetId; name: string; app: string; appearance?: Builtin }

export const dshPet = { id: 'dsh', name: '小鲸', app: 'DSH' } as const

export function petFromSearch(search: string): Pet | undefined {
  const id = new URLSearchParams(search).get('pet')
  return id === 'dsh' ? dshPet : pets.find(pet => pet.id === id)
}

// Demo snapshots live only in this view. Real quotas and alert deduplication
// will belong to the runtime adapter and native core, never to this reducer.
type Reaction = 'pet' | 'low' | 'restored'
export interface Preview {
  remaining: number
  sleeping: boolean
  reaction?: Reaction
  pending?: Exclude<Reaction, 'pet'>
}
export const initialPreview: Preview = { remaining: 35, sleeping: false }
export type Action =
  | { type: 'pet' | 'nap' | 'settle' | 'reset' }
  | { type: 'sample'; remaining: number }

export function previewReducer(state: Preview, action: Action): Preview {
  switch (action.type) {
    case 'reset':
      return initialPreview
    case 'pet':
      return { ...state, sleeping: false, reaction: 'pet' }
    case 'nap':
      return state.sleeping
        ? { ...state, sleeping: false, reaction: state.pending, pending: undefined }
        : { ...state, sleeping: true, reaction: undefined }
    case 'settle':
      return { ...state, reaction: state.pending, pending: undefined }
    case 'sample': {
      const { remaining } = action
      if (!Number.isFinite(remaining) || remaining < 0 || remaining > 100 ||
          remaining === state.remaining) return state
      const wasLow = state.remaining <= 10
      const low = remaining <= 10
      if (wasLow === low) return { ...state, remaining }
      const reaction = low ? 'low' : 'restored'
      if (state.sleeping || state.reaction === 'pet') return { ...state, remaining, pending: reaction }
      return { ...state, remaining, reaction }
    }
  }
}

export function display(state: Preview): { pose: DrawFairyProps['pose']; message: string } {
  if (state.sleeping) return { pose: 'sleep', message: '呼噜呼噜…' }
  switch (state.reaction) {
    case 'low': return { pose: 'tired', message: '只剩 ' + state.remaining + '% 啦' }
    case 'restored': return { pose: 'happy', message: '又充满活力啦！' }
    case 'pet': return { pose: 'happy', message: '再摸一下！' }
    default: return { pose: 'idle', message: '' }
  }
}
