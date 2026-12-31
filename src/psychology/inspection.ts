import { createContext, useCallback, useState } from 'react'
import type { PetId } from '../preview/model'

// Each mounted live page registers a distinct object. It carries no draft,
// displayed state or authority to change the saved recipe.
export interface Inspection {
  id: PetId
  visualRevision: number
  revision: number
}

type Observe = (page: Inspection) => () => void
export const InspectionContext = createContext<Observe | undefined>(undefined)

export function useInspection() {
  const [page, set] = useState<Inspection>()
  const observe = useCallback<Observe>(instance => {
    set(instance)
    return () => set(current => current === instance ? undefined : current)
  }, [])
  return { page, observe }
}
