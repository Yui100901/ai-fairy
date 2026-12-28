import { useEffect, useRef, useState } from 'react'
import type { PetId } from '../preview/model'

interface Status {
  autostart: boolean | null
  running: Partial<Record<PetId, boolean>>
  fullscreen: boolean
}
export interface FollowApi {
  status(): Promise<Status>
  setAutostart(enabled: boolean): Promise<Status>
  watch(listener: () => void): Promise<() => void>
}

export function useFollow(api?: FollowApi) {
  const [status, setStatus] = useState<Status>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const latest = useRef(0)
  useEffect(() => {
    if (!api) return
    let closed = false
    let stop: (() => void) | undefined
    const refresh = async () => {
      if (closed) return
      const n = ++latest.current
      try {
        const next = await api.status()
        if (n === latest.current) setStatus(next)
      } catch {
        if (n === latest.current) setStatus(undefined)
      }
    }
    void api.watch(refresh).then(off => {
      if (closed) return off()
      stop = off
      void refresh()
    }).catch(refresh)
    window.addEventListener('focus', refresh)
    return () => {
      closed = true
      latest.current++
      window.removeEventListener('focus', refresh)
      stop?.()
    }
  }, [api])

  async function setAutostart(enabled: boolean) {
    if (!api || busy) return false
    setBusy(true)
    setError('')
    try {
      const next = await api.setAutostart(enabled)
      latest.current++
      setStatus(next)
      return next.autostart === enabled
    } catch {
      setError('无法更改登录启动，请检查系统设置。')
      return false
    } finally {
      setBusy(false)
    }
  }
  return { status, busy, error, setAutostart }
}
