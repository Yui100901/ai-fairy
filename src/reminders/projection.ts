import type { Profile } from '../profiles/model'
import type { SourceId } from '../quota/api'
import type { Event, RulesView } from './client'

// Profiles and native assignments arrive independently. A profile may withhold
// a grant immediately, but cannot create one or substitute another provider.
export function confirmedSource(config: RulesView, pet: Profile) {
  const source = config.assigned[pet.id]
  if (!pet.enabled || !source || !config.active.includes(source) || config.rules.disabled.includes(source) ||
    source !== (config.rules.selected[pet.id] ?? pet.runtime)) return
  if (source === 'dsh' && !(pet.runtime === 'dsh' && pet.dshEnabled && pet.dshBalance)) return
  return source
}

type Owner = Pick<Profile, 'generation' | 'revision'>
export type Wallet = ReadonlyMap<string, Owner>

// One observed edit can be a rename. An unseen intermediate revision
// could have withdrawn the grant even when the generation stayed put.
export function continuous(previous: Owner | undefined, next: Owner) {
  return !!previous && previous.generation === next.generation &&
    (next.revision === previous.revision || next.revision === previous.revision + 1)
}

type ViewEvent = Extract<Event, { kind: 'view' }>
type Ticket = { id: string; revision: number; ticket: number }

// Guard the presentation side of a single native subscription. An empty
// terminal view withdraws data even if a newer projection arrived first.
export function projection(pets: () => Profile[], clear: (id: string, ticket: number) => void,
  publishWallet: (owners: Wallet) => void) {
  let config: RulesView | undefined
  const accounts = new Map<SourceId, string | null>()
  const readings = new Map<SourceId, number>()
  const retired = new Map<SourceId, number>()
  const pending = new Map<string, Ticket & { source: SourceId; shown: boolean; voice: boolean }>()
  let lastOffer = 0
  // A shared reading can lose recipients, never gain them. A busy view may
  // already carry the next request number but still contain the old snapshot.
  let wallet: Wallet = new Map()
  let request: { reading: number; owners: Wallet } | undefined
  let lastWallet = 0

  function walletOwners(approved?: ViewEvent['walletRevisions']): Wallet {
    return new Map(pets().filter(p => config && confirmedSource(config, p) === 'dsh' &&
      (!approved || approved[p.id] === p.revision))
      .map(p => [p.id, { generation: p.generation, revision: p.revision }]))
  }

  function recipient({ id, revision }: Ticket) {
    const pet = pets().find(p => p.id === id && p.revision === revision)
    if (!config || !pet?.alerts || config.rules.quota[id]?.mode === 'display') return
    const source = confirmedSource(config, pet)
    if (source && source !== 'dsh') return source
  }

  function invalidate(source?: SourceId) {
    if (wallet.size || request) {
      const allowed: Wallet = source === 'dsh' ? new Map() : walletOwners()
      const retained = (owners: Wallet) =>
        new Map([...allowed].filter(([id, owner]) => continuous(owners.get(id), owner)))
      if (request) request.owners = retained(request.owners)
      const keep = retained(wallet)
      if (keep.size !== wallet.size || [...keep].some(([id, owner]) => owner.revision !== wallet.get(id)?.revision)) {
        publishWallet(wallet = keep)
      }
    }
    for (const [id, item] of pending) {
      if (item.source !== source && item.source === recipient(item) &&
        (!item.voice || config?.rules.quota[id]?.voice)) continue
      pending.delete(id)
      if (item.shown) clear(id, item.ticket)
    }
  }

  function retire(source: SourceId, reading = 0) {
    retired.set(source, Math.max(reading, readings.get(source) ?? 0, retired.get(source) ?? 0))
    accounts.delete(source)
    invalidate(source)
  }

  return {
    invalidate,
    rules(next: RulesView) {
      if (config && next.rules.revision < config.rules.revision) return false
      for (const source of config?.active ?? []) {
        if (!next.active.includes(source) || next.rules.disabled.includes(source)) retire(source)
      }
      // Monitoring edits also increment the rules revision without
      // revoking the host's quota offers. Only drop affected recipients.
      config = next
      invalidate()
      return true
    },
    account(source: SourceId, ref: string | null) {
      if (ref && accounts.get(source) === ref) return false
      accounts.set(source, ref)
      invalidate(source)
      return true
    },
    view(event: ViewEvent) {
      const { source, reading, snapshot } = event
      if (!snapshot && !event.busy) {
        retire(source, reading)
        return true
      }
      if (!config?.active.includes(source) || config.rules.disabled.includes(source) ||
        reading <= (retired.get(source) ?? 0) || reading < (readings.get(source) ?? 0)) return false
      if (snapshot && (snapshot.runtime !== source ||
        (accounts.has(source) && accounts.get(source) !== snapshot.accountRef))) return false
      if (source !== 'dsh' && (event.busy || event.error || readings.get(source) !== reading)) invalidate(source)
      if (source === 'dsh' && reading > lastWallet) {
        if (event.busy && request?.reading !== reading) request = { reading, owners: walletOwners() }
        if (!event.busy && snapshot && !event.error) {
          lastWallet = reading
          // The host checks the original revision again after I/O.
          const approved = walletOwners(event.walletRevisions)
          const owners = request?.reading === reading ? request.owners : approved
          wallet = new Map([...approved].filter(([id, owner]) => continuous(owners.get(id), owner)))
          request = undefined
          publishWallet(wallet)
        }
      }
      readings.set(source, reading)
      return true
    },
    offer(event: Ticket & { monitor?: boolean }, ready: boolean) {
      // The owner issues increasing ticket numbers on this ordered channel.
      // Withdrawing a ticket must not make a delayed copy eligible again.
      if (event.ticket <= lastOffer) return
      lastOffer = event.ticket
      // A monitor can offer the same actor a ticket while a quota
      // acknowledgement is in flight. It must not replace that ticket.
      if (event.monitor) return ready
      const source = ready && recipient(event)
      if (source) pending.set(event.id, { ...event, source, shown: false, voice: !!config?.rules.quota[event.id]?.voice })
      // Older offers had no category, so the host may be asking about
      // an unrelated monitor. A typed quota offer must still be eligible.
      return ready && (event.monitor === undefined || !!source)
    },
    show(event: Ticket) {
      const item = pending.get(event.id)
      if (!item || item.shown || item.ticket !== event.ticket || item.revision !== event.revision ||
        item.source !== recipient(event)) return false
      item.shown = true
      return true
    },
    clear(event: Pick<Ticket, 'id' | 'ticket'>) {
      if (pending.get(event.id)?.ticket === event.ticket) pending.delete(event.id)
    },
    reset() {
      config = undefined
      invalidate()
    },
  }
}
