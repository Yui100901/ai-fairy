import { openChannel } from '../runtime/channel'
import { useEffect, useRef, useState } from 'react'
import type { PetId } from '../preview/model'

// Mirror short-lived animation cues between same-origin local windows. No
// command can change visibility, persist state or trigger a runtime.
const name = 'ai-fairy:paper:v1'
export type Cue = 'check' | 'throw' | 'catch' | 'clear' | 'busy'
type Signal = { round: string; pet: PetId; cue: Cue }
export function paperChannel() {
  try { return openChannel(name) }
  catch { return undefined } // The workbench can still play on its own.
}

export function usePaperCue(id: PetId, unavailable: boolean) {
  const [current, setCurrent] = useState<Signal>()
  const busy = useRef(unavailable)
  const interrupt = useRef<() => void>(undefined)
  useEffect(() => {
    busy.current = unavailable
    if (unavailable) interrupt.current?.()
  }, [unavailable])
  useEffect(() => {
    const channel = paperChannel()
    if (!channel) return
    let active: string | undefined
    const stop = () => {
      if (active) channel.postMessage({ round: active, pet: id, cue: 'busy' })
      active = undefined
      setCurrent(undefined)
    }
    interrupt.current = stop
    channel.onmessage = ({ data }: MessageEvent<Signal>) => {
      if (!data || data.pet !== id || typeof data.round !== 'string') return
      if (data.cue === 'clear') {
        if (active === data.round) {
          active = undefined
          setCurrent(undefined)
        }
        return
      }
      if (data.cue !== 'check' && data.cue !== 'throw' && data.cue !== 'catch') return
      // A window opened or remounted halfway through a round has not
      // accepted that round. Ignore late catches after cancellation, too.
      if (data.cue === 'check') {
        active = data.round
        setCurrent(undefined)
      }
      if (data.round !== active) return
      if (busy.current || document.hidden) stop()
      else if (data.cue !== 'check') setCurrent(data)
    }
    document.addEventListener('visibilitychange', stop)
    return () => {
      document.removeEventListener('visibilitychange', stop)
      interrupt.current = undefined
      if (active) channel.postMessage({ round: active, pet: id, cue: 'busy' })
      channel.close()
    }
  }, [id])
  useEffect(() => {
    if (!current) return
    const timer = window.setTimeout(() => setCurrent(undefined), 820)
    return () => window.clearTimeout(timer)
  }, [current])
  if (!current || unavailable || current.pet !== id) return
  return { action: 'playing' as const, message: current.cue === 'throw' ? '接住！' : '接到啦！' }
}
