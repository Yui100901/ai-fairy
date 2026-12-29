import { useEffect, useRef, useState } from 'react'
import type { Profile } from '../profiles/model'
import { display, initialPreview, previewReducer, type Action, type Preview } from './model'

export function usePreviews(pets: Profile[]) {
  // Display order and the selected look can change during a reaction.
  const [states, set] = useState(new Map<string, Preview>())
  const keys = pets.map(pet => pet.id + '/' + pet.generation)
  const roster = JSON.stringify(keys.sort())
  useEffect(() => {
    const active = new Set<string>(JSON.parse(roster))
    set(prev => {
      const next = new Map([...prev].filter(([key]) => active.has(key)))
      return next.size === prev.size ? prev : next
    })
  }, [roster])
  return Object.fromEntries(pets.map(pet => {
    const key = pet.id + '/' + pet.generation
    const state = states.get(key) ?? initialPreview
    const send = (action: Action) => set(prev => {
      const next = previewReducer(prev.get(key) ?? initialPreview, action)
      return new Map(prev).set(key, next)
    })
    return [pet.id, { state, send, ...display(state) }]
  }))
}

export type CardPreview = ReturnType<typeof usePreviews>[string]

export function PreviewTimer({ preview: { state, send } }: { preview: CardPreview }) {
  const dispatch = useRef(send)
  dispatch.current = send
  useEffect(() => {
    if (!state.reaction || state.sleeping) return
    const id = window.setTimeout(() => dispatch.current({ type: 'settle' }), 2200)
    return () => window.clearTimeout(id)
  }, [state])
  return null
}
