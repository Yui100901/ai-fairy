import { useEffect, useRef, useState } from 'react'
import type { Builtin } from '../preview/model'

interface Status {
  custom?: Partial<Record<Builtin, boolean>>
  quiet?: boolean
  autostart: boolean | null
  running: Partial<Record<Builtin, boolean>>
  fullscreen: boolean
}
export interface FollowApi {
  status(): Promise<Status>
  setAutostart(enabled: boolean): Promise<Status>
  setQuiet?(enabled: boolean): Promise<Status>
  setExecutable?(appId: Builtin, clear: boolean): Promise<Status>
  watch(listener: () => void): Promise<() => void>
}

export function useFollow(api?: FollowApi) {
  const [status, setStatus] = useState<Status>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const latest = useRef(0)
  const [pendingQuiet, setPendingQuiet] = useState<boolean>()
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
        // A failed refresh must not silently re-enable sounds or reminders.
        if (n === latest.current) setStatus(prev => prev && { ...prev, autostart: null, running: {} })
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
  async function setQuiet(enabled: boolean) {
    if (!api?.setQuiet || pendingQuiet !== undefined) return
    const request = ++latest.current
    setPendingQuiet(enabled)
    setError('')
    try {
      const next = await api.setQuiet(enabled)
      if (latest.current === request) setStatus(next)
    } catch {
      setError('未能同步本次勿扰，请重试。')
    } finally {
      setPendingQuiet(undefined)
    }
  }

  async function setExecutable(appId: Builtin, clear: boolean) {
    if (!api?.setExecutable) return
    const next = await api.setExecutable(appId, clear)
    // The native file dialog may cause a focus refresh before it commits.
    latest.current++
    setStatus(next)
  }
  // Mute immediately. Unmute only after native confirmation.
  const quiet = pendingQuiet === true || status?.quiet
  return { status, busy, error, setAutostart, setExecutable, setQuiet, quiet }
}
