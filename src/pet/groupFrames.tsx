import { useState } from 'react'
import { PackFairy } from '../appearance/PackFairy'
import type { FairyProps } from '../appearance/drawFairy'
import { painted } from '../appearance/frameMeter'
import type { Visual } from '../profiles/model'

interface Frame {
  size: number
  pose: FairyProps['pose']
  action: string
}

function copyFrame(source: HTMLCanvasElement, copy: HTMLCanvasElement) {
  const context = copy.getContext('2d')
  if (!context) return
  const edge = Math.max(1, Math.round(parseFloat(copy.style.width) * window.devicePixelRatio))
  if (copy.width !== edge || copy.height !== edge) copy.width = copy.height = edge
  else context.clearRect(0, 0, edge, edge)
  context.drawImage(source, 0, 0, edge, edge)
  for (const field of ['aspect', 'regions']) {
    const value = source.dataset[field]
    if (copy.dataset[field] === value) continue
    if (value === undefined) delete copy.dataset[field]
    else copy.dataset[field] = value
  }
  painted()
}

function channel(index: number) {
  const copies = new Set<HTMLCanvasElement>()
  return {
    paint(source: HTMLCanvasElement) {
      for (const copy of copies) copyFrame(source, copy)
    },
    attach(copy: HTMLCanvasElement | null) {
      if (!copy) return
      copies.add(copy)
      // A still image or a reduced-motion source may never paint again.
      const source = copy.closest('.fairy-stage')
        ?.querySelector<HTMLCanvasElement>(`[data-member="${index}"] canvas`)
      if (source && !document.hidden && window.CanvasRenderingContext2D) copyFrame(source, copy)
      return () => { copies.delete(copy) }
    },
  }
}

// Each distinct animation has one player, one candidate selection and one
// clock. Reuse its largest visible canvas for the other members, including
// the pack's letterbox and custom touch regions. No offscreen players.
export function useGroupFrames(visual: Visual, frames: Frame[]) {
  const [channels] = useState(() => frames.map((_, index) => channel(index)))
  const sources = new Map<string, number>()
  const keys = frames.map(({ action, pose, size }, index) => {
    const key = action + '/' + pose
    const previous = sources.get(key)
    if (previous === undefined || frames[previous]!.size < size) sources.set(key, index)
    return key
  })
  return frames.map(({ size, pose, action }, index) => {
    const source = sources.get(keys[index]!)!
    const { paint, attach } = channels[source]!
    return source === index
      ? <PackFairy petId={visual.appearance} packId={visual.packId} size={size}
        pose={pose} action={action} onPaint={frames.length > 1 ? paint : undefined} />
      : <canvas ref={attach} key={'copy-' + size} aria-hidden="true" width={size} height={size}
        style={{ display: 'block', width: size, height: size }} />
  })
}
