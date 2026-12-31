import { useLayoutEffect, useRef } from 'react'
import { observeFrameGeometry } from '../appearance/frame'
import { alignNest, type NapStage } from './nap'
import './nest.css'

// A mirror may inherit the source's frame after this child mounts. Use the
// member's own canvas, never the largest canvas's screen coordinates.
export function Nest({ stage, turn }: { stage: NapStage; turn: number }) {
  const ref = useRef<HTMLSpanElement>(null)
  useLayoutEffect(() => {
    const element = ref.current
    const owner = element?.parentElement
    if (!element || !owner) return
    const align = () => {
      const canvas = owner.querySelector('canvas')
      element.hidden = !canvas || !alignNest(canvas, element)
    }
    align()
    return observeFrameGeometry(owner, align)
  }, [stage, turn])
  return <span aria-hidden="true" ref={ref} className="fairy-nest" />
}
