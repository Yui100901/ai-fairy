import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import type { Preferences } from '../social/model'

type Phase = 'request' | 'sulk'
interface Options {
  enabled: boolean
  available: boolean
  revision: string
  watch?: { id: number; playing: boolean }
  temperament?: Preferences['temperament']
}

const invitations = {
  calm: '下一个轮到我吗？',
  playful: '这边还空着一个脑袋！',
  shy: '我也可以吗…',
  brave: '下一位，我！',
}

// A short, per-opening response to a confirmed watch. The coordinator
// still owns partner choice, reservations and settlement. No extra IPC.
export function useAffection({ enabled, available, revision, watch, temperament }: Options) {
  const [phase, set] = useState<Phase>()
  const [soothed, answer] = useState(false)
  const last = useRef<number>(undefined)
  const quietUntil = useRef(0)
  const id = watch?.playing ? watch.id : undefined

  useLayoutEffect(() => {
    last.current = undefined
    quietUntil.current = 0
    set(undefined)
    answer(false)
  }, [revision])

  useLayoutEffect(() => {
    if (!enabled || !available) {
      if (id !== undefined) last.current = id
      if (!enabled) answer(false)
      set(undefined)
      return
    }
    answer(false)
    if (id === undefined || last.current === id) return
    last.current = id
    const now = performance.now()
    if (now < quietUntil.current) return
    quietUntil.current = now + 180_000
    set('request')
  }, [enabled, available, id])

  useLayoutEffect(() => {
    if (!phase) return
    const timer = window.setTimeout(() => set(phase === 'request' ? 'sulk' : undefined),
      phase === 'request' ? 2400 : 3600)
    return () => window.clearTimeout(timer)
  }, [phase])

  const head = useCallback((soothe?: (id: number) => void) => {
    if (!enabled) return
    quietUntil.current = performance.now() + 300_000
    answer(!!phase)
    set(undefined)
    if (phase && last.current !== undefined) soothe?.(last.current)
  }, [enabled, phase])

  const reaction = enabled && available && phase
    ? phase === 'request' ? { action: 'listening' as const, message: invitations[temperament ?? 'calm'] }
      : { action: 'tired' as const, message: '哼，先歇一会儿…' }
    : undefined
  return { head, reaction, soothed: enabled && soothed }
}
