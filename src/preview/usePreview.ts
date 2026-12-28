import { useEffect, useReducer } from 'react'
import { display, initialPreview, previewReducer } from './model'

export function usePreview(generation?: number) {
  const [state, send] = useReducer(previewReducer, initialPreview)
  useEffect(() => { send({ type: 'reset' }) }, [generation])
  useEffect(() => {
    if (!state.reaction || state.sleeping) return
    const id = window.setTimeout(() => send({ type: 'settle' }), 2200)
    return () => window.clearTimeout(id)
  }, [state])
  return { state, send, ...display(state) }
}
