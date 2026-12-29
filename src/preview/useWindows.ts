import { useCallback, useEffect, useRef, useState } from 'react'
import type { Desktop } from '../desktop'
import type { PetId } from './model'

const readError = '无法读取桌面窗口。请重试或重新打开主窗口。'

export function useWindows(host?: Desktop) {
  const [open, setOpen] = useState<PetId[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const sequence = useRef(0)

  const refresh = useCallback(async () => {
    if (!host) return
    const current = ++sequence.current
    try {
      const ids = await host.list()
      if (current !== sequence.current) return
      setOpen(ids)
      setError(last => last === readError ? '' : last)
    } catch {
      if (current === sequence.current) setError(readError)
    }
  }, [host])

  useEffect(() => {
    if (!host) return
    let active = true
    let stop: (() => void) | undefined
    void host.watch(() => { if (active) void refresh() }).then(unlisten => {
      if (!active) return unlisten()
      stop = unlisten
      void refresh()
    }).catch(() => {
      if (active) {
        setError('窗口监听不可用。返回主窗口时将重新读取。')
        void refresh()
      }
    })
    window.addEventListener('focus', refresh)
    return () => {
      active = false
      sequence.current++
      stop?.()
      window.removeEventListener('focus', refresh)
    }
  }, [host, refresh])

  async function perform(operation: () => Promise<void>) {
    if (!host || busy) return
    setBusy(true)
    setError('')
    try {
      await operation()
    } catch {
      setError('桌面窗口操作失败。可继续在这里玩，或稍后重试。')
    } finally {
      await refresh()
      setBusy(false)
    }
  }

  const toggle = (id: PetId) => perform(() => host!.show(id, !open.includes(id)))
  const summon = (id: PetId) => perform(() => host!.show(id, true))
  const hideAll = host?.hideAll ? () => perform(host.hideAll!) : undefined
  const showAll = host?.showAll ? () => perform(host.showAll!) : undefined
  const recall = host?.recall
    ? () => perform(host.recall!)
    : undefined
  return { open, busy, error, toggle, summon, hideAll, showAll, recall }
}
