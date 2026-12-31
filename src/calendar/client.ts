import { Channel, invoke, isTauri } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { getCurrentWindow } from '@tauri-apps/api/window'
import type { Diary, Plan } from './clock'
import { legacyCalendar } from './migration'

export interface Offer { ticket: number; id: string; revision: number; actors: number[]; voiceUntil?: number }
type Draft = Omit<Plan, 'since' | 'through' | 'delivered' | 'waiting' | 'nextAt'>
type Change = { type: 'delete'; id: string } | { type: 'put'; entry: Draft } | { type: 'dismiss' }

export function nativeCalendar() {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window && isTauri()
}

export function draftOf(plan: Plan): Draft {
  const { since: _start, through: _stamp, delivered: _sent, nextAt: _next, waiting: _busy, ...draft } = plan
  return draft
}

// One-way upgrade only. The host imports the old text only when its private
// diary doesn't yet exist. Do not erase a failed import or a concurrent edit.
export async function openDiary(key?: string) {
  const old = key ? legacyCalendar(key) : undefined
  const legacy = old?.raw ?? null
  const { book, imported } = await invoke<{ book: Diary; imported: boolean }>('calendar_open', { legacy })
  old?.complete(imported)
  return book
}

export function editDiary(revision: number, change: Change) {
  return invoke<Diary>('calendar_edit', { revision, change })
}

export async function onChange(refresh: (revision: number) => void) {
  return listen<number>('calendar-changed', event => refresh(event.payload), { target: getCurrentWindow().label })
}

export function watch(present: (offer: Offer) => void, fail: () => void) {
  let live = true, id: number | undefined
  const unwatch = (watchId: number) => void invoke('calendar_unwatch', { watchId }).catch(() => {})
  const events = new Channel<Offer>(offer => { if (live) present(offer) })
  void invoke<number>('calendar_watch', { events }).then(watchId => {
    if (live) id = watchId
    else unwatch(watchId)
  }, () => { if (live) fail() })
  function close() {
    if (!live) return
    live = false
    window.removeEventListener('pagehide', close)
    if (id !== undefined) unwatch(id)
  }
  window.addEventListener('pagehide', close)
  return close
}

export function claim(ticket: number, accepted: boolean) {
  return invoke<boolean>('calendar_claim', { ticket, accepted }).catch(() => false)
}
