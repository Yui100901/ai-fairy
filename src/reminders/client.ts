import { Channel, invoke } from '@tauri-apps/api/core'
import type { Action } from '../appearance/actions'
import type { PetId } from '../preview/model'
import type { Level, QuotaItem, Snapshot, SourceId } from '../quota/api'
import type { MonitorMetric, MonitorRule, MonitorView, Presentation, Route, Rules } from './rules'

export interface Status {
  level: Level
  by: PetId | null
  silent: boolean
  waiting: boolean
  skipped: PetId[]
}
export interface RulesView {
  kind: 'rules'
  rules: Rules
  active: SourceId[]
  candidates: SourceId[]
  assigned: Partial<Record<PetId, SourceId>>
  order: Partial<Record<SourceId, PetId[]>>
}
export interface Show {
  kind: 'show'
  ticket: number
  id: PetId
  revision: number
  level: Level
  percent: number | null
  motion: Action | null
  item: QuotaItem | null
  expires: number
  voiceUntil: number | null
  resource?: string
}
type PetEvent = Show | { kind: 'offer'; ticket: number; id: PetId; revision: number; monitor?: boolean }
  | { kind: 'clear'; ticket: number; id: PetId }
export type Event = PetEvent | RulesView | { kind: 'error' }
  | { kind: 'monitors'; rows: MonitorView[] }
  | { kind: 'account'; source: SourceId; accountRef: string | null }
  | { kind: 'view'; source: SourceId; reading: number; busy: boolean; error: string | null;
      walletRevisions?: Partial<Record<PetId, number>>; snapshot: Snapshot | null; status: Status | null; limits: (number | null)[] }

export type Edit =
  | { kind: 'monitor'; id: PetId; metric: MonitorMetric; value: MonitorRule | null }
  | { kind: 'present'; id: PetId; value: Presentation }
  | { kind: 'route'; source: SourceId; value: Route }
  | { kind: 'select'; id: PetId; value: string }
  | { kind: 'toggle'; source: SourceId; enabled: boolean }
  | { kind: 'refresh'; source: SourceId | null }
  | { kind: 'limit'; source: SourceId; reading: number; index: number; value: number | null }

interface Legacy { hidden: PetId[]; disabled: SourceId[] }

export const reminders = {
  listen(listener: (event: Event) => void, legacy: Legacy) {
    const events = new Channel<Event>(listener)
    return invoke<number>('quota_listen', { events, legacy })
  },
  presence(key: number, busy: boolean, blocked: PetId[], hidden: boolean) {
    return invoke<void>('quota_presence', { key, busy, blocked, hidden })
  },
  dispose(key: number) { return invoke<void>('quota_dispose', { key }) },
  edit(key: number, revision: number, edit: Edit) {
    return invoke<void>('quota_preferences', { key, revision, edit })
  },
  attach(listener: (event: PetEvent) => void) {
    const events = new Channel<PetEvent>(listener)
    return invoke<void>('quota_attach', { events })
  },
  respond(ticket: number, accepted: boolean) {
    return invoke<void>('quota_response', { ticket, accepted })
  },
}
export type ReminderApi = typeof reminders
