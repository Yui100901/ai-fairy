import { useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { getFrame, setFrame, type RenderFrame } from '../appearance/frame'
import { PackFairy } from '../appearance/PackFairy'
import type { FairyProps } from '../appearance/drawFairy'
import { painted } from '../appearance/frameMeter'
import type { Visual } from '../profiles/model'
import { currentFrame } from './legacyFrame'

interface Frame {
  size: number
  pose: FairyProps['pose']
  action: string
  // Different per-member visual states cannot share a player.
  expression?: string
}

function clear(copy: HTMLCanvasElement | null) {
  if (!copy) return
  if (getFrame(copy)) copy.width = copy.width
  setFrame(copy, null)
}

function copyFrame(frame: RenderFrame, copy: HTMLCanvasElement) {
  const edge = Math.max(1, Math.round(parseFloat(copy.style.width) * window.devicePixelRatio))
  if (copy.width !== edge || copy.height !== edge) copy.width = copy.height = edge
  try {
    frame.copyTo(copy)
    setFrame(copy, frame, !getFrame(copy))
    painted()
  } catch {
    clear(copy)
  }
}

function channel(id: number) {
  let source: HTMLCanvasElement | undefined
  let latest: RenderFrame | undefined
  const copies = new Set<HTMLCanvasElement>()
  function reset() {
    source?.removeEventListener('fairy-frame-ready', check)
    source = latest = undefined
    for (const copy of copies) clear(copy)
  }
  function check() {
    if (source && getFrame(source) === null) reset()
  }
  return {
    id, reset,
    paint(canvas: HTMLCanvasElement) {
      if (document.hidden || !canvas.isConnected) return
      const frame = currentFrame(canvas)
      if (!frame) return reset()
      if (source !== canvas) {
        source?.removeEventListener('fairy-frame-ready', check)
        source = canvas
        source.addEventListener('fairy-frame-ready', check)
      }
      latest = frame
      for (const copy of copies) copyFrame(frame, copy)
    },
    attach(copy: HTMLCanvasElement | null) {
      if (!copy) return
      copies.add(copy)
      // A still image may never paint again. Never sample an empty source.
      if (latest && source?.isConnected && !document.hidden) copyFrame(latest, copy)
      else clear(copy)
      return () => {
        copies.delete(copy)
        clear(copy)
      }
    },
  }
}

type Channel = ReturnType<typeof channel>

function Source({ visual, frame, slot }: { visual: Visual; frame: Frame; slot: Channel }) {
  const { size, pose, action, expression } = frame
  useLayoutEffect(() => slot.reset, [slot, size, pose, action, expression, visual.appearance, visual.packId])
  return <PackFairy key={expression} petId={visual.appearance} packId={visual.packId} size={size}
    pose={pose} action={action} onPaint={slot.paint} />
}

// The key follows the player, not its current button. Moving the largest
// surface preserves the player's candidate and clock when sizes are equal.
export function useGroupFrames(visual: Visual, frames: Frame[], root?: RefObject<HTMLElement | null>) {
  const [hidden, setHidden] = useState<Set<number>>(() => new Set())
  const active = useRef(new Map<string, Channel>())
  const pool = useRef<Channel[]>([])
  const sources = new Map<string, number>()
  const keys = frames.map(({ action, pose, size, expression }, index) => {
    const key = JSON.stringify([action, pose, expression])
    const previous = sources.get(key)
    if (previous === undefined || (!hidden.has(index) &&
        (hidden.has(previous) || frames[previous]!.size < size))) sources.set(key, index)
    return key
  })

  const slots = new Map<string, Channel>()
  for (const key of sources.keys()) {
    const slot = active.current.get(key)
    if (slot) slots.set(key, slot)
  }
  while (pool.current.length < sources.size) pool.current.push(channel(pool.current.length))
  const reserved = new Set(slots.values())
  const free = pool.current.filter(slot => !reserved.has(slot))
  for (const key of sources.keys()) if (!slots.has(key)) slots.set(key, free.shift()!)
  useLayoutEffect(() => { active.current = slots })
  useLayoutEffect(() => {
    const hide = () => {
      if (document.hidden) for (const slot of active.current.values()) slot.reset()
    }
    document.addEventListener('visibilitychange', hide)
    return () => document.removeEventListener('visibilitychange', hide)
  }, [])

  const images = frames.map((frame, index) => {
    const key = keys[index]!
    const slot = slots.get(key)!
    if (sources.get(key) === index) {
      return <Source key={'player-' + slot.id} visual={visual} frame={frame} slot={slot} />
    }
    const { size } = frame
    return <canvas ref={hidden.has(index) ? clear : slot.attach} key={'copy-' + index + '-' + size}
      aria-hidden="true" width={size} height={size} style={{ display: 'block', width: size, height: size }} />
  })

  // Observe all buttons together. A player may be off-screen while one of
  // its copies is still in view. Discard callbacks for the previous layout.
  const layout = images.map(image => image.key).join('/')
  useLayoutEffect(() => {
    const element = root?.current
    if (!element || typeof IntersectionObserver === 'undefined' || frames.length === 1) {
      setHidden(old => old.size ? new Set() : old)
      return
    }
    let live = true
    const observer = new IntersectionObserver(entries => {
      if (!live || document.hidden) return
      setHidden(old => {
        const next = new Set(old)
        for (const { target, isIntersecting } of entries) {
          const index = Number(target.getAttribute('data-member'))
          if (isIntersecting) next.delete(index)
          else next.add(index)
        }
        return next.size === old.size && [...old].every(i => next.has(i)) ? old : next
      })
    })
    element.querySelectorAll('[data-member]').forEach(button => observer.observe(button))
    return () => {
      live = false
      observer.disconnect()
    }
  }, [root, layout, frames.length])
  return images
}
