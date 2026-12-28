import type { FairyProps } from '../pet/drawFairy'

export type PetId = FairyProps['petId']
export const pets = [
  { id: 'codex', name: '小白', app: 'Codex' },
  { id: 'antigravity', name: '星星', app: 'Antigravity' },
] as const satisfies ReadonlyArray<{ id: PetId; name: string; app: string }>
export type Pet = (typeof pets)[number]

export function petFromSearch(search: string) {
  const id = new URLSearchParams(search).get('pet')
  return pets.find(pet => pet.id === id)
}

// Demo snapshots live only in this view. Real quotas and alert deduplication
// will belong to the runtime adapter and native core, never to this reducer.
type Reaction = 'pet' | 'low' | 'restored'
export interface Preview {
  remaining: number
  sleeping: boolean
  reaction?: Reaction
}
export const initialPreview: Preview = { remaining: 35, sleeping: false }
export type Action =
  | { type: 'pet' | 'nap' | 'settle' }
  | { type: 'sample'; remaining: number }

export function previewReducer(state: Preview, action: Action): Preview {
  switch (action.type) {
    case 'pet':
      return { ...state, sleeping: false, reaction: 'pet' }
    case 'nap':
      return { ...state, sleeping: !state.sleeping, reaction: undefined }
    case 'settle':
      return { ...state, reaction: undefined }
    case 'sample': {
      const { remaining } = action
      if (!Number.isFinite(remaining) || remaining < 0 || remaining > 100 ||
          remaining === state.remaining) return state
      const wasLow = state.remaining <= 10
      const low = remaining <= 10
      const reaction = wasLow === low ? state.reaction : low ? 'low' : 'restored'
      return { ...state, remaining, reaction }
    }
  }
}

export function display(state: Preview): { pose: FairyProps['pose']; message: string } {
  if (state.sleeping) return { pose: 'sleep', message: '呼噜呼噜…' }
  switch (state.reaction) {
    case 'low': return { pose: 'tired', message: '只剩 ' + state.remaining + '% 啦' }
    case 'restored': return { pose: 'happy', message: '又充满活力啦！' }
    case 'pet': return { pose: 'happy', message: '再摸一下！' }
    default: return { pose: 'idle', message: '' }
  }
}
