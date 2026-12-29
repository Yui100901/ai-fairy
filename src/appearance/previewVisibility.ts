import { createContext } from 'react'

// A modal covers the room, but the browser still reports its cards as
// intersecting the viewport. Release those players before opening a preview.
export const CoveredPreviews = createContext(false)
