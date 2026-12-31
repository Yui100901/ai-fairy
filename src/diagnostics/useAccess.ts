import { useCallback, useEffect, useRef, useState } from 'react'
import type { Desktop } from '../desktop'
import type { Builtin, PetId } from '../preview/model'
import type { Profile } from '../profiles/model'
import { sessionReady, type Report } from './Diagnostics'

interface Access { notice?: string; enabled: boolean; accountRef: string | null; epoch: number }

export function useAccess(host: Desktop | undefined, pets: Profile[]) {
  const [access, set] = useState<Partial<Record<Builtin, Access>>>({})
  const [focus, setFocus] = useState<{ petId: PetId; serial: number }>()
  const [diagnostics, setDiagnostics] = useState<{ runtime: Builtin; serial: number }>()
  const serial = useRef(0)
  const [quotaEpochs, setQuotaEpochs] = useState({ codex: 0, antigravity: 0, dsh: 0 })
  const observed = useRef<Partial<Record<Builtin, string | null>>>({})
  const visits = useRef({ codex: 0, antigravity: 0, dsh: 0 })

  const enabledDsh = pets.some(p => p.runtime === 'dsh' && p.dshEnabled)
  useEffect(() => {
    visits.current.dsh++
    set(prev => prev.dsh ? { ...prev, dsh: undefined } : prev)
  }, [enabledDsh])
  useEffect(() => {
    if (focus && !pets.some(p => p.id === focus.petId)) setFocus(undefined)
  }, [focus, pets])
  const open = useCallback((petId: PetId) => {
    setFocus({ petId, serial: ++serial.current })
  }, [])

  useEffect(() => {
    if (!host?.watchChat) return
    let active = true
    let stop: (() => void) | undefined
    void host.watchChat(id => { if (active) open(id) }).then(off => {
      if (active) stop = off
      else off()
    }).catch(() => { /* The chat buttons in the workbench remain available. */ })
    return () => {
      active = false
      stop?.()
    }
  }, [host, open])

  function diagnose(runtime: Builtin) {
    setFocus(undefined)
    setDiagnostics({ runtime, serial: ++serial.current })
  }

  function probe(runtime: Builtin) {
    const epoch = ++visits.current[runtime]
    set(prev => ({ ...prev, [runtime]: { enabled: false, accountRef: null, epoch } }))
    return (result: Report) => {
      if (visits.current[runtime] !== epoch) return false
      const loggedIn = result.login === (runtime === 'codex' ? 'chatgpt' : 'signedIn')
      const enabled = sessionReady(runtime, result)
      const accountRef = loggedIn ? result.accountRef ?? null : null
      if (result.login !== 'unknown' && (observed.current[runtime] !== accountRef || !loggedIn)) {
        // Revoke the old snapshot immediately, even if the next read fails.
        observed.current[runtime] = accountRef
        setQuotaEpochs(prev => ({ ...prev, [runtime]: epoch }))
      }
      set(prev => ({ ...prev, [runtime]: { enabled, accountRef, epoch } }))
      return true
    }
  }

  // Only a known, unchanged account may retain a previous decision. The
  // frontend epoch also separates anonymous logins without altering generation.
  function account(runtime: Builtin, accountRef: string | null) {
    observed.current[runtime] = accountRef
    const epoch = ++visits.current[runtime]
    set(prev => accountRef && prev[runtime]?.accountRef === accountRef ? prev
      : { ...prev, [runtime]: { enabled: false, accountRef, epoch } })
  }

  function resetSource(runtime: Builtin) {
    const epoch = ++visits.current[runtime]
    delete observed.current[runtime]
    setQuotaEpochs(prev => ({ ...prev, [runtime]: epoch }))
    set(prev => ({ ...prev, [runtime]: { enabled: false, accountRef: null, epoch } }))
  }

  function revoked(runtime: Builtin, reason: 'signedOut' | 'stale') {
    const epoch = ++visits.current[runtime]
    const notice = reason === 'signedOut' ? '登录已失效，请在官方应用登录后重新检测。'
      : '账号或绑定已变化，请重新检测。'
    observed.current[runtime] = null
    setQuotaEpochs(prev => ({ ...prev, [runtime]: epoch }))
    set(prev => ({ ...prev, [runtime]: { enabled: false, accountRef: null, epoch, notice } }))
  }

  const notices = { codex: access.codex?.notice, antigravity: access.antigravity?.notice, dsh: access.dsh?.notice }
  const targets = pets.map(pet => {
    if (pet.runtime === 'unbound' || (pet.runtime === 'dsh' && !pet.dshEnabled) || (pet.chat && pet.chat.mode !== 'official')) return { ...pet, accountRef: null }
    const entry = access[pet.runtime]
    return entry ? { ...pet, accountRef: entry.accountRef } : pet
  })
  const enabled = { codex: access.codex?.enabled, antigravity: access.antigravity?.enabled, dsh: access.dsh?.enabled }
  const epochs = { codex: access.codex?.epoch, antigravity: access.antigravity?.epoch, dsh: access.dsh?.epoch }
  return {
    targets, enabled, epochs, quotaEpochs, resetSource, revoked, notices, focus, open, close: () => setFocus(undefined), diagnostics, diagnose, probe, account,
  }
}
