import { useLayoutEffect, useRef, useState } from 'react'
import { isPetId, type PetId, type Builtin } from '../preview/model'
import type { Routing } from '../panels/quota/routing'
import type { Profile } from '../profiles/model'
import { isRuntime, sourceNames, type SourceId } from '../quota/api'
import { message, type View } from '../quota/monitor'
import type { Edit, ReminderApi, RulesView, Show, Status } from './client'
import type { MonitorView, Preferences, Rules } from './rules'
import { confirmedSource, continuous, projection, type Wallet } from './projection'

// Upgrade only. An old WebView can withhold access, never grant it.
// Explicit legacy bindings stay hidden until reconfirmed in the native editor.
function legacy() {
  const key = 'fairy.quota.routing.v2'
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? '{}')
    const hidden = Object.keys(saved?.selected ?? {}).filter(isPetId)
    const disabled: SourceId[] = Array.isArray(saved?.disabled)
      ? saved.disabled.filter((s: string) => Object.hasOwn(sourceNames, s)) : []
    return { hidden, disabled }
  } catch {
    // A damaged legacy file must neither enable a source on first use
    // nor interfere with an already established native store.
    return { hidden: [], disabled: Object.keys(sourceNames) as SourceId[] }
  }
}

const empty: Rules = { revision: 0, quota: {}, routes: {}, disabled: [], selected: {} }

function retained<T>(config: RulesView, old: Partial<Record<SourceId, T>>) {
  const next: Partial<Record<SourceId, T>> = {}
  for (const id of config.active) {
    if (old[id] && !config.rules.disabled.includes(id)) next[id] = old[id]
  }
  return next
}

interface Input {
  busy: boolean
  blocked: PetId[]
  pets: Profile[]
  open: PetId[]
  account(source: Builtin, ref: string | null): void
  show(event: Show): void
  clear(id: PetId, ticket: number): void
}

// React holds read-only projections. Only the native owner can open a provider,
// determine the recipient or confirm a ticket. No WebView polling or replay.
export function useQuotaReminders(api: ReminderApi | undefined, input: Input) {
  const current = useRef(input)
  current.current = input
  const live = useRef<ReturnType<typeof projection> | undefined>(undefined)
  const [key, setKey] = useState<number>()
  const [config, setConfig] = useState<RulesView>()
  const [wallet, setWallet] = useState<Wallet>(new Map())
  const [balances, setBalances] = useState<Partial<Record<SourceId, View>>>({})
  const [receipts, setReceipts] = useState<Partial<Record<SourceId, Status>>>({})
  const [monitors, setMonitors] = useState<MonitorView[]>([])
  const [error, report] = useState('')
  useLayoutEffect(() => {
    setKey(undefined)
    setWallet(new Map())
    setConfig(undefined)
    setMonitors([])
    setBalances({})
    setReceipts({})
    report('')
    if (!api) return
    const access = projection(() => current.current.pets, (id, ticket) => current.current.clear(id, ticket), setWallet)
    live.current = access
    let active = true
    let session: number | undefined
    const connect = async () => {
      session = await api.listen(e => {
        if (!active) return
        const state = current.current
        switch (e.kind) {
          case 'monitors': setMonitors(e.rows); break
          case 'rules':
            if (access.rules(e)) {
              setConfig(e)
              setBalances(old => retained(e, old))
              setReceipts(old => retained(e, old))
            }
            break
          case 'view':
            if (!access.view(e)) return
            setBalances(old => ({ ...old, [e.source]: { busy: e.busy, snapshot: e.snapshot ?? undefined,
              error: message(e.source, e.error), reading: e.reading, limits: e.limits } }))
            setReceipts(old => ({ ...old, [e.source]: e.status ?? undefined }))
            break
          case 'account':
            if (access.account(e.source, e.accountRef)) {
              setBalances(old => ({ ...old, [e.source]: undefined }))
              setReceipts(old => ({ ...old, [e.source]: undefined }))
            }
            if (isRuntime(e.source) && e.source !== 'dsh') state.account(e.source, e.accountRef)
            break
          case 'offer': {
            const ready = !document.hidden && !state.busy && !state.blocked.includes(e.id) &&
              !document.querySelector('dialog[open]') && state.pets.some(p => p.id === e.id && p.revision === e.revision)
            const accept = access.offer(e, ready)
            if (accept !== undefined) void api.respond(e.ticket, accept).catch(() => {})
            break
          }
          case 'show':
            if (e.expires > Date.now() && !document.hidden && !state.busy && !state.blocked.includes(e.id) &&
              state.pets.some(p => p.id === e.id && p.revision === e.revision) &&
              (e.resource || (e.item && access.show(e)))) state.show(e)
            break
          case 'clear': access.clear(e); state.clear(e.id, e.ticket); break
          case 'error':
            access.reset()
            setConfig(undefined)
            setBalances({})
            setReceipts({})
            setMonitors([])
            report('本机提醒无法保存，已暂停。')
        }
      }, legacy())
      if (active) setKey(session)
      else void api.dispose(session).catch(() => {})
    }
    void connect().catch(() => { if (active) report('无法读取本机提醒规则，已暂停额度提醒。') })
    return () => {
      active = false
      live.current = undefined
      access.reset()
      if (session !== undefined) void api.dispose(session).catch(() => {})
    }
  }, [api])

  const stamp = JSON.stringify([input.busy, input.blocked, input.open, input.pets.map(p => [p.id, p.revision])])
  useLayoutEffect(() => {
    live.current?.invalidate()
    if (!api || key === undefined) return
    const send = () => {
      const { busy, blocked } = current.current
      void api.presence(key, busy, blocked, document.hidden).catch(() => report('无法同步额度提醒状态。'))
    }
    document.addEventListener('visibilitychange', send)
    window.addEventListener('focus', send)
    send()
    return () => {
      document.removeEventListener('visibilitychange', send)
      window.removeEventListener('focus', send)
    }
  }, [api, key, stamp])

  const rules = config?.rules ?? empty
  function edit(change: Edit) {
    if (!api || !config || key === undefined) return
    void api.edit(key, rules.revision, change).then(() => report('')).catch(reason =>
      report(typeof reason === 'string' ? reason : '本机提醒规则未保存，请检查存储空间。'))
  }
  const prefs: Preferences = {
    monitors, monitor: (id, metric, value) => edit({ kind: 'monitor', id, metric, value }),
    rules, failed: !config, unavailable: !api, error: api ? error : '当前预览不支持原生额度提醒。',
    present: (id, value) => edit({ kind: 'present', id, value }),
    route: (source, value) => edit({ kind: 'route', source, value }),
  }
  const routing: Routing | undefined = config && {
    candidates: config.candidates, active: config.active.filter(id => input.pets.some(p => confirmedSource(config, p) === id)),
    order: config.order,
    source: pet => confirmedSource(config, pet), pref: rules, edit,
    toggle: source => edit({ kind: 'toggle', source, enabled: rules.disabled.includes(source) }),
    select: (id, value) => edit({ kind: 'select', id, value }),
    retry: () => edit({ kind: 'refresh', source: null }),
  }
  const hasWallet = (pet: Profile) => continuous(wallet.get(pet.id), pet) && routing?.source(pet) === 'dsh'
  const visible = balances.dsh?.snapshot && !input.pets.some(hasWallet) ? { ...balances, dsh: undefined } : balances
  function cardView(pet: Profile, source: SourceId) {
    return source === 'dsh' && !hasWallet(pet) ? undefined : balances[source]
  }
  return { prefs, routing, balances: visible, receipts, cardView }
}
