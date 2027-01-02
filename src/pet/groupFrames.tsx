import { useCallback, useLayoutEffect, useReducer, useRef, useState, type RefObject } from 'react'
import { getFrame, invalidateFrame, setFrame, type RenderFrame } from '../appearance/frame'
import type { DemoTime } from '../appearance/demoTime'
import { Fairy } from '../appearance/Fairy'
import type { LiftInput } from '../appearance/pack'
import type { Gaze, Pose } from '../appearance/actions'
import { painted } from '../appearance/frameMeter'
import type { Visual } from '../profiles/model'

interface Frame {
  size: number
  pose: Pose
  gaze?: Gaze
  lift?: LiftInput
  action: string
  // Different per-member visual states cannot share a player.
  expression?: string
  timeline?: number
  sourceId?: string
  localPose?: string
  onPoseEnd?: () => void
  round?: number
  still?: boolean
  demoRoll?: number
  demoTime?: DemoTime
  paint?(canvas: HTMLCanvasElement): void
}

function clear(copy: HTMLCanvasElement | null, holdPixels = false) {
  if (!copy) return
  // After a handoff invalidation getFrame is already null. The source's
  // timeout, a hidden copy or detachment must still erase retained pixels.
  if (!holdPixels) copy.width = copy.width
  invalidateFrame(copy, holdPixels, true)
}

function copyFrame(frame: RenderFrame, copy: HTMLCanvasElement) {
  const edge = Math.max(1, Math.round(parseFloat(copy.style.width) * window.devicePixelRatio))
  if (copy.width !== edge || copy.height !== edge) copy.width = copy.height = edge
  try {
    frame.copyTo(copy)
    setFrame(copy, frame, !getFrame(copy), true)
    painted()
  } catch {
    clear(copy)
  }
}

function channel(id: number) {
  let source: HTMLCanvasElement | undefined
  let latest: RenderFrame | undefined
  const copies = new Set<HTMLCanvasElement>()
  function reset(holdPixels = false) {
    source = latest = undefined
    for (const copy of copies) clear(copy, holdPixels)
  }
  return {
    id, reset,
    paint(canvas: HTMLCanvasElement) {
      if (document.hidden || !canvas.isConnected) return
      const frame = getFrame(canvas)
      if (!frame) return reset()
      source = canvas
      latest = frame
      for (const copy of copies) copyFrame(frame, copy)
    },
    sync() {
      // Run after all source layout updates. A new copy may attach before a
      // source moves or resizes, while the previous frame is still published.
      if (!latest || !source?.isConnected || document.hidden) return
      for (const copy of copies) if (getFrame(copy) !== latest) copyFrame(latest, copy)
    },
    attach(copy: HTMLCanvasElement | null) {
      if (!copy) return
      copies.add(copy)
      return () => {
        copies.delete(copy)
        clear(copy)
      }
    },
  }
}

type Channel = ReturnType<typeof channel>

type ReportFailure = (retry: () => void, reason: string) => void

function Source({ visual, frame, slot, report }: {
  visual: Visual; frame: Frame; slot: Channel; report?: ReportFailure
}) {
  // The retry and revision belong to the player, even when its largest
  // member changes. Mirrors have no player and cannot register retries.
  const [revision, retry] = useReducer((value: number) => value + 1, 0)
  // A saved change to the hit map invalidates even a fully painted still.
  // Keep an unrelated owner edit (e.g. adding a copy) off the media clock.
  const hotspots = visual.interactionMap?.hotspotRevision
  const { size, pose, action, expression, paint } = frame
  const painted = useCallback((canvas: HTMLCanvasElement) => {
    slot.paint(canvas)
    paint?.(canvas)
  }, [slot, paint])
  return <Fairy key={expression} appearance={visual.appearance} packId={visual.packId} modelSettings={visual.modelSettings ?? undefined}
    instanceId={visual.id} sourceId={frame.sourceId} round={frame.round} target={'desktop/' + slot.id} size={size}
    revision={hotspots ? hotspots + '/' + revision : revision}
    ownerRevision={visual.revision} onModelFailure={reason => report?.(retry, reason)}
    purpose={visual.group?.copies.length ? 'group' : 'desktop'}
    pose={pose} gaze={frame.gaze} lift={frame.lift} action={action} localPose={frame.localPose}
    still={frame.still} demoRoll={frame.demoRoll} demoTime={frame.demoTime}
    onPaint={painted} onInvalidate={slot.reset} onPoseEnd={frame.onPoseEnd} />
}

// The key follows the player, not its current button. Moving the largest
// surface preserves the player's candidate and clock when sizes are equal.
export function useGroupFrames(visual: Visual, frames: Frame[], root?: RefObject<HTMLElement | null>,
  report?: ReportFailure) {
  const [hidden, setHidden] = useState<Set<number>>(() => new Set())
  const active = useRef(new Map<string, Channel>())
  const pool = useRef<Channel[]>([])
  const sources = new Map<string, number>()
  const keys = frames.map(({ action, pose, size, expression, timeline, sourceId, round, localPose }, index) => {
    const key = JSON.stringify([action, pose, expression, timeline, sourceId, round, localPose])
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
  // When timelines converge the surviving player need not be slot zero.
  // On its next action, reuse a mounted scene before reviving an idle slot.
  const mounted = new Set(active.current.values())
  const free = [...mounted, ...pool.current.filter(slot => !mounted.has(slot))]
    .filter(slot => !reserved.has(slot))
  for (const key of sources.keys()) if (!slots.has(key)) slots.set(key, free.shift()!)
  useLayoutEffect(() => {
    active.current = slots
    for (const slot of slots.values()) slot.sync()
  })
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
      return <Source key={'player-' + slot.id} visual={visual} frame={frame} slot={slot} report={report} />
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
      if (!live) return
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
