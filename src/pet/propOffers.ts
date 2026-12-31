import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import type { Hotspot } from '../appearance/hotspots'
import type { ActionRef } from '../runtime/single'
import type { Question } from './StoryChoice'

interface Pins {
  activateOffers?: (enabled: boolean) => void
  invitation?: (hotspot: string) => ActionRef | undefined
  invite?: (id: ActionRef, hotspot: string, valid: () => boolean) => Promise<void>
}

interface Tap { hotspot: string; id: ActionRef; at: number }
interface Press { confirm?: string; tap?: Tap }
type Location = Pick<Hotspot, 'id' | 'accepts'> & { action?: string }

// A press is never carried to a new question, even on the same painted
// action. Ordinary head/body taps remain available outside an opt-in entry.
export function usePropOffers(question: Question | undefined, pins: Pins, enabled: boolean, key: string, performing = false) {
  const down = useRef<Press>(undefined)
  const captured = useRef(false)
  const first = useRef<Tap>(undefined)
  const timer = useRef<number>(undefined)
  const generation = useRef(0)
  const [guarding, guard] = useState(false)
  const cancel = useCallback(() => {
    ++generation.current
    window.clearTimeout(timer.current)
    down.current = first.current = undefined
    guard(false)
  }, [])
  useLayoutEffect(() => { pins.activateOffers?.(enabled) }, [enabled, pins.activateOffers])
  useLayoutEffect(() => {
    cancel()
    return cancel
  }, [key, enabled, question?.key, cancel])

  function matches(spot?: Location, member = 0) {
    const receipt = question?.receive
    return receipt && receipt.member === member && spot?.id === receipt.hotspot && spot.action === receipt.action &&
      spot.accepts.includes('prop')
  }
  function invite(spot?: Location, member = 0) {
    if (member || !enabled || question || !spot?.accepts.includes('prop') || spot.action !== 'core:idle') return
    const id = pins.invitation?.(spot.id)
    return id && { id, hotspot: spot.id, at: performance.now() }
  }
  function press(spot?: Location, member = 0) {
    const prior = first.current
    cancel()
    captured.current = !!question || !!(performing && spot?.accepts.includes('prop'))
    if (question) {
      down.current = { confirm: matches(spot, member) ? question.key : undefined }
      return true
    }
    const tap = invite(spot, member)
    if (tap) {
      if (prior && prior.id === tap.id && prior.hotspot === tap.hotspot) first.current = prior
      down.current = { tap }
    }
    return captured.current || !!tap
  }
  function release(spot?: Location, member = 0, received?: () => void) {
    const held = down.current, prior = first.current
    const consumed = captured.current
    captured.current = false
    cancel()
    if (question) {
      if (held?.confirm === question.key && matches(spot, member)) {
        question.receive?.accept()
        received?.()
      }
      return true
    }
    if (!held?.tap) return consumed
    const tap = invite(spot, member)
    if (!tap || tap.id !== held.tap.id || tap.hotspot !== held.tap.hotspot || tap.at - held.tap.at > 500) return true
    const gap = prior ? held.tap.at - prior.at : Infinity
    if (gap > 1600) first.current = tap
    else if (gap >= 450) {
      guard(true)
      const version = generation.current
      const valid = () => generation.current === version && performance.now() - tap.at <= 1900
      timer.current = window.setTimeout(() => {
        timer.current = window.setTimeout(cancel, 1500)
        if (!valid() || !pins.invite) return cancel()
        void pins.invite(tap.id, tap.hotspot, valid).finally(() => {
          if (version === generation.current) cancel()
        })
      }, 400)
    }
    return true
  }
  return { guarding, press, release, cancel }
}
