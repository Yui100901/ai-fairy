import { useLayoutEffect, useRef, useState } from 'react'
import type { LiftInput } from '../appearance/pack'
import type { MemberHit } from './gesture'
import { interactionFor } from '../appearance/interactions'

export const liftMessages = { lift: '咦，飞起来了！', swing: '晃悠悠…', long: '能放我下来吗？', shake: '慢一点呀！', release: '准备落地…' }

// Samples are screen deltas, never window-local movement. Two substantial
// reversals distinguish shaking from the last fast stroke of a throw.
export function suspension(start: number) {
  let last = start, tilt = 0, direction = 0, turn = 0, travel = 0, shakeUntil = 0
  let stroke = start
  function sample(now: number, dx = 0) {
    const dt = now - last
    if (dt < 0 || dt > 250 || !Number.isFinite(dx)) {
      tilt = travel = direction = turn = shakeUntil = 0
      dx = 0
    }
    tilt = Math.max(-18, Math.min(18, tilt * Math.exp(-Math.max(0, dt) / 115) - dx * .32))
    last = now
    if (now - stroke > 260) {
      travel = direction = turn = 0
      stroke = now
    }
    travel += dx
    if (Math.abs(travel) >= 16) {
      const sign = Math.sign(travel)
      if (sign !== direction) {
        if (direction && turn && now - turn <= 260) shakeUntil = now + 440
        turn = direction ? now : 0
        direction = sign
      }
      travel = 0
      stroke = now
    }
    const age = now - start
    const phase: LiftInput['phase'] = age < interactionFor('lift')!.durationMs ? 'lift' :
      now < shakeUntil ? 'shake' : age >= 3000 ? 'long' : 'swing'
    return { phase, tilt: Math.round(tilt * 10) / 10 }
  }
  return sample
}

export function useLift(identity: string, dragging: boolean, inAir: boolean) {
  const [pose, set] = useState<LiftInput>()
  const serial = useRef(0)
  const stop = useRef<() => void>(undefined)
  function clear() {
    stop.current?.()
    stop.current = undefined
    set(undefined)
  }
  useLayoutEffect(() => {
    clear()
    return () => stop.current?.()
  }, [identity])
  useLayoutEffect(() => {
    if (pose && !dragging && !inAir) clear()
  }, [dragging, inAir, pose])
  function start(point: MemberHit, first: PointerEvent) {
    clear()
    const pressed = point.hotspot?.accepts.includes('grip') ? point.hotspot : undefined
    const base = { round: ++serial.current, grip: point.grip, pressed, hotspot: pressed?.id }
    const sample = suspension(performance.now())
    let x = first.screenX
    let last = sample(performance.now())
    set({ ...base, ...last })
    const update = (dx = 0) => {
      const next = sample(performance.now(), dx)
      if (last.phase === next.phase && last.tilt === next.tilt) return
      set({ ...base, ...next })
      last = next
    }
    function move(e: PointerEvent) {
      if (e.pointerId !== first.pointerId || !(e.buttons & 1)) return
      if (e.shiftKey) return clear()
      update(e.screenX - x)
      x = e.screenX
    }
    const timer = window.setInterval(() => update(), 50)
    window.addEventListener('pointermove', move)
    stop.current = () => {
      window.removeEventListener('pointermove', move)
      window.clearInterval(timer)
    }
  }
  function release() {
    stop.current?.()
    stop.current = undefined
    set(old => old && { ...old, phase: 'release', tilt: 0 })
  }
  return { pose, start, clear, release }
}
