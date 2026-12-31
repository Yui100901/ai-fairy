import { useEffect, useLayoutEffect, useState, type RefObject } from 'react'
import { contentBounds, type Contact } from '../appearance/atomic'
import type { RenderFrame } from '../appearance/frame'
import { resolveAction } from '../appearance/pack'
import type { Visual } from '../profiles/model'
import { visibleFrame } from '../social/firstFrame'
import { seat, seatChoice, seatedRatio, walkingHint, type PerchAction, type Support } from '../social/perch'

interface Props {
  visual: Visual
  support: Support
  select: (command: PerchAction, anchor?: number) => void
}

export function PerchControls({ visual, support, select }: Props) {
  const [choice, set] = useState<ReturnType<typeof seatChoice>>()
  const { id, packId, revision } = visual
  useEffect(() => {
    let current = true
    set(undefined)
    if (!packId) set(seatChoice(visual))
    else void resolveAction(packId, seat, { petId: id, sourceId: 'builtin' })
      .catch(() => undefined)
      .then(plan => { if (current) set(seatChoice(visual, plan)) })
    return () => { current = false }
  }, [id, revision, packId, visual.modelSettings])
  return <>
    <span className="fairy-model-reason" role="status">
      {support.edge === 'top' ? '窗口上沿' : '窗口下沿'} · {support.pose === 'sit' && support.anchor !== 1 ? '坐姿' : '站立'}
      {support.walkBlocked ? ' · 前方空间不足，已停步' : support.blocked ? ' · 空间不足，保持原姿势' : choice?.note && ' · ' + choice.note}
    </span>
    <button type="button" disabled={!choice} onClick={() => select('sit', choice?.anchor)}>坐下</button>
    <button type="button" onClick={() => select('stand')}>站立</button>
    <button type="button" onClick={() => select('left')}>向左走</button>
    <button type="button" onClick={() => select('right')}>向右走</button>
    <button type="button" onClick={() => select('stop')}>停步</button>
    <button type="button" onClick={() => select('leave')}>离开窗沿</button>
  </>
}

// The native window owns the support. Only compensate for the difference
// between the resting silhouette and the actually selected clip inside it.
export function alignContact(frame: RenderFrame, target: number, size: number, seated: boolean) {
  const pixels = contentBounds(frame)
  if (!pixels || !Number.isFinite(target)) return 0
  const shown = frame.interaction
  const actualSeat = seated && shown?.selected === seat
  const id = actualSeat ? 'sit' : 'foot'
  const marks: readonly Contact[] = shown?.markers ?? []
  const mark = marks.find(m => m.id === id)
  const node = mark?.bone ? 'bone:' + mark.bone : mark?.node?.replace(/^(node|bone):/, 'node:$&')
  const projection = node && frame.project?.(node)
  const ratio = mark?.y ?? (actualSeat ? seatedRatio : 1)
  const y = projection ? projection.y : pixels.y + pixels.height * ratio
  if (!Number.isFinite(y) || y < 0 || y > 1) return 0
  return Math.round(size * Math.max(-pixels.y, Math.min(1 - pixels.y - pixels.height, target - y)))
}

export function usePerchAlignment(root: RefObject<HTMLElement | null>, target: number | undefined, size: number, seated: boolean,
  direction?: 'left' | 'right', mapped = false) {
  const [hint, show] = useState('')
  useLayoutEffect(() => {
    const element = root.current
    show('')
    if (!element || target === undefined) return
    const adjust = () => {
      const frame = visibleFrame(element)
      if (direction) show(walkingHint(direction, mapped, frame))
      let offset = 0
      try { if (frame && !frame.placeholder) offset = alignContact(frame, target, size, seated) }
      catch { /* Missing canvas data must not preserve the previous alignment. */ }
      element.style.setProperty('--support-offset', '0 ' + offset + 'px')
    }
    adjust()
    element.addEventListener('fairy-frame-ready', adjust, true)
    return () => {
      element.removeEventListener('fairy-frame-ready', adjust, true)
      element.style.removeProperty('--support-offset')
    }
  }, [root, target, size, seated, direction, mapped])
  return direction ? hint : undefined
}
