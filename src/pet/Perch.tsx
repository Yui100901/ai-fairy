import { useEffect, useLayoutEffect, useState, type RefObject } from 'react'
import { contentBounds, type Contact } from '../appearance/atomic'
import { observeFrameGeometry, type RenderFrame } from '../appearance/frame'
import { resolveAction } from '../appearance/pack'
import type { Visual } from '../profiles/model'
import { visibleFrame } from '../social/firstFrame'
import { hang, hangHands, ledgePoint, seat, seatChoice, seatedRatio, walkingHint, type PerchAction, type Support } from '../social/perch'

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
      {support.edge === 'top' ? '窗口上沿' : '窗口下沿'} · {support.pose === 'hang' ? '双手悬挂' : support.pose === 'sit' && support.anchor !== 1 ? '坐姿' : '站立'}
      {support.walkBlocked ? ' · 前方空间不足，已停步' : support.blocked ? ' · 空间不足，保持原姿势' : support.pose !== 'hang' && choice?.note && ' · ' + choice.note}
    </span>
    {support.pose !== 'hang' && <button type="button" disabled={!packId} onClick={() => select('hang')}>双手悬挂</button>}
    <button type="button" disabled={!choice} onClick={() => select('sit', choice?.anchor)}>坐下</button>
    <button type="button" onClick={() => select('stand')}>站立</button>
    <button type="button" onClick={() => select('left')}>向左走</button>
    <button type="button" onClick={() => select('right')}>向右走</button>
    <button type="button" onClick={() => select('stop')}>停步</button>
    <button type="button" onClick={() => select('leave')}>{support.pose === 'hang' ? '松手' : '离开窗沿'}</button>
  </>
}

// The native window owns the support. Only compensate for the difference
// between the resting silhouette and the actually selected clip inside it.
export function alignContact(frame: RenderFrame, target: number, size: number, seated: boolean, moving?: string) {
  const pixels = contentBounds(frame)
  if (!pixels || !Number.isFinite(target)) return 0
  const shown = frame.interaction
  const offset = (y: number) => Math.round(size * Math.max(-pixels.y, Math.min(1 - pixels.y - pixels.height, target - y)))
  if (moving) {
    if (!shown || shown.request !== moving || frame.placeholder) return 0
    const base = moving.replace(/-(left|right)$/, '')
    if (shown.selected !== moving && shown.selected !== base) return 0
    if (moving === hang) {
      const hands = hangHands(frame, size, pixels)
      return hands ? offset(pixels.y + pixels.height * (hands[0][1] + hands[1][1]) / 2) : 0
    }
    const point = base === 'interaction:ledge-climb'
      ? ledgePoint(frame, pixels, 'hand') ?? ledgePoint(frame, pixels, 'left-hand') ?? ledgePoint(frame, pixels, 'right-hand')
      : ledgePoint(frame, pixels, 'foot')
    return point ? offset(pixels.y + pixels.height * point[1]) : 0
  }
  const actualSeat = seated && shown?.selected === seat
  const id = actualSeat ? 'sit' : 'foot'
  const marks: readonly Contact[] = shown?.markers ?? []
  const mark = marks.find(m => m.id === id)
  const node = mark?.bone ? 'bone:' + mark.bone : mark?.node?.replace(/^(node|bone):/, 'node:$&')
  const projection = node && frame.project?.(node)
  const ratio = mark?.y ?? (actualSeat ? seatedRatio : 1)
  const y = projection ? projection.y : pixels.y + pixels.height * ratio
  if (!Number.isFinite(y) || y < 0 || y > 1) return 0
  return offset(y)
}

export function usePerchAlignment(root: RefObject<HTMLElement | null>, target: number | undefined, size: number, seated: boolean,
  direction?: 'left' | 'right', mapped = false, moving?: string) {
  const [hint, show] = useState('')
  useLayoutEffect(() => {
    const element = root.current
    show('')
    if (!element || target === undefined) return
    const adjust = () => {
      const frame = visibleFrame(element)
      if (direction) show(walkingHint(direction, mapped, frame))
      let offset = 0
      try { if (frame && !frame.placeholder) offset = alignContact(frame, target, size, seated, moving) }
      catch { /* Missing canvas data must not preserve the previous alignment. */ }
      element.style.setProperty('--support-offset', '0 ' + offset + 'px')
    }
    adjust()
    const stop = observeFrameGeometry(element, adjust)
    return () => {
      stop()
      element.style.removeProperty('--support-offset')
    }
  }, [root, target, size, seated, direction, mapped, moving])
  return direction ? hint : undefined
}
