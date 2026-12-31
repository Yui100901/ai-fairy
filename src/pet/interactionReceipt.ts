import { useLayoutEffect, useState, type RefObject } from 'react'
import { getFrame } from '../appearance/frame'
import { interactionAtoms } from '../appearance/interactions'
import { actionNames, type Action } from '../appearance/actions'

const names = new Map<string, string>(interactionAtoms.map(a => [a.id, a.name]))

function display(action: string) {
  const key = action.replace(/^core:/, '')
  return names.get(action) ?? (Object.hasOwn(actionNames, key) ? actionNames[key as Action] :
    action === 'duet:wave' ? '挥手' : action)
}

// A successful command does not imply the actor actually painted its clip.
// Keep only the most recent visible result for the current appearance.
export function useInteractionReceipt(root: RefObject<HTMLElement | null>, identity: string) {
  const [receipt, set] = useState('')
  useLayoutEffect(() => {
    set('')
    const element = root.current
    if (!element) return
    function read(event: Event) {
      if (!(event.target instanceof HTMLCanvasElement)) return
      const frame = getFrame(event.target)
      if (!frame || frame.placeholder || !frame.interaction) return
      const { request, selected, media, reason } = frame.interaction
      if (!names.has(request)) return
      const action = request === selected ? display(request) : display(request) + ' → ' + display(selected)
      set([action, media, reason].filter(Boolean).join(' · '))
    }
    element.addEventListener('fairy-frame-ready', read)
    return () => element.removeEventListener('fairy-frame-ready', read)
  }, [root, identity])
  return receipt
}
