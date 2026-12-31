import { vi } from 'vitest'
import type { Event, ReminderApi, RulesView } from '../src/reminders/client'
import type { Snapshot } from '../src/quota/api'

// Explicit wire fixtures only. No simulated scheduler, threshold or routing logic.
export function config(patch: Partial<RulesView> = {}): RulesView {
  return {
    kind: 'rules', candidates: ['codex'], active: ['codex'],
    assigned: { codex: 'codex' }, order: { codex: ['codex'] },
    rules: { selected: {}, disabled: [], revision: 1, quota: {}, routes: {} },
    ...patch,
  }
}
export function view(snapshot: Snapshot, error: string | null = null): Event {
  return { kind: 'view', source: snapshot.runtime, snapshot, reading: 123, busy: false, error, status: null, limits: [] }
}

export function fixture() {
  let emit!: (event: Event) => void
  let pet!: Parameters<ReminderApi['attach']>[0]
  const reminders = {
    listen: vi.fn<ReminderApi['listen']>(async callback => { emit = callback; return 123 }),
    attach: vi.fn<ReminderApi['attach']>(async callback => { pet = callback }),
    edit: vi.fn<ReminderApi['edit']>(async () => {}),
    respond: vi.fn<ReminderApi['respond']>(async () => {}),
    dispose: vi.fn<ReminderApi['dispose']>(async () => {}),
    presence: vi.fn<ReminderApi['presence']>(async () => {}),
  }
  const host = {
    quota: { reminders, read: vi.fn() },
    list: async () => [], watch: async () => vi.fn(), drag: vi.fn(), show: vi.fn(),
  }
  return { host, reminders, emit: (event: Event) => emit(event), pet: (event: Parameters<typeof pet>[0]) => pet(event) }
}
