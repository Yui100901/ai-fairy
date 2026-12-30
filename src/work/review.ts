import { isBuiltin, isPetId, type Builtin } from '../preview/model'
import type { Profile } from '../profiles/model'
import type { WorkFeed } from './model'

export type Feeds = Partial<Record<string, WorkFeed>>
export type Offline = Partial<Record<string, boolean>>
export type Epochs = Partial<Record<Builtin, number>>
export type Owner = Pick<Profile, 'id' | 'generation' | 'runtime' | 'enabled' | 'dshEnabled'>
export interface Day {
  id: string; runtime: Builtin; generation: number
  first: number; last: number; done: number; failed: number; peak: number
}
export interface Review { enabled: boolean; days: Day[] }
export const reviewKey = 'fairy.work.review.v1'

function startOfDay(now: number, offset = 0) {
  const d = new Date(now)
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + offset).getTime()
}

const count = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0
function valid(day: Day) {
  return isPetId(day.id) && isBuiltin(day.runtime) && count(day.generation) &&
    count(day.done) && count(day.failed) && count(day.peak) && day.peak <= 64 &&
    count(day.first) && count(day.last)
}
function current(day: Day, now: number) {
  return valid(day) && day.first >= startOfDay(now, -29) && day.last <= now &&
    day.first <= day.last && startOfDay(day.first) === startOfDay(day.last)
}

export function readReview(now: number): Review {
  try {
    const raw = localStorage.getItem(reviewKey)
    if (raw && raw.length <= 100_000) {
      const data: unknown = JSON.parse(raw)
      if (Array.isArray(data) && typeof data[0] === 'boolean') {
        const days: Day[] = []
        for (const row of data.slice(1)) {
          if (!Array.isArray(row) || row.length !== 8) continue
          const [id, runtime, generation, first, last, done, failed, peak] = row
          const day = { id, runtime, generation, first, last, done, failed, peak }
          if (current(day, now)) days.push(day)
        }
        return { enabled: data[0], days }
      }
    }
  } catch { /* Discard unreadable local data. */ }
  return { enabled: false, days: [] }
}

// Explicit projection in both directions. No event, task, account, bridge
// credentials, raw user label or transport object may cross this boundary.
export function writeReview(review: Review) {
  try {
    if (!review.enabled && !review.days.length) localStorage.removeItem(reviewKey)
    else {
      const rows = review.days.filter(valid).map(d =>
        [d.id, d.runtime, d.generation, d.first, d.last, d.done, d.failed, d.peak])
      localStorage.setItem(reviewKey, JSON.stringify([review.enabled, ...rows]))
    }
    return true
  } catch { return false }
}

export function freshFeed(pet: Owner, feeds: Feeds) {
  const feed = feeds[pet.id]
  if (pet.enabled && feed?.generation === pet.generation && feed.runtime === pet.runtime) return feed
}

function local(pet: Owner) {
  return pet.enabled && isPetId(pet.id) && isBuiltin(pet.runtime) &&
    (pet.runtime !== 'dsh' || pet.dshEnabled) && count(pet.generation)
}

// The local bridge issues a separate inbox per binding. Different inboxes
// can mirror the same external Agent. Never add their anonymous counts.
export class ReviewCursor {
  private previous: Feeds = {}
  private epochs?: Epochs

  observe(state: Review, pets: Owner[], feeds: Feeds, offline: Offline, epochs: Epochs, now: number) {
    const seen = new Set<WorkFeed>()
    const former = this.previous
    const access = this.epochs
    this.previous = {}
    this.epochs = { ...epochs }
    const days = state.days.filter(d => {
      const pet = pets.find(p => p.id === d.id)
      if (!pet || !local(pet) || pet.runtime !== d.runtime || pet.generation !== d.generation || !current(d, now)) return false
      if (access && access[d.runtime] !== epochs[d.runtime]) return false
      // A failed transport is a gap. Explicitly disabling the integration
      // revokes the binding and erases even a paused journal.
      return !former[d.id] || offline[d.id] || freshFeed(pet, feeds)?.source === 'local'
    })
    let changed = days.length !== state.days.length
    // Keep the owner of a shared snapshot stable across roster reordering.
    for (const pet of [...pets].sort((a, b) => a.id.localeCompare(b.id))) {
      const feed = freshFeed(pet, feeds)
      if (!feed || !local(pet) || !isBuiltin(pet.runtime) || feed.source !== 'local' || seen.has(feed)) continue
      seen.add(feed)
      this.previous[pet.id] = feed
      const last = former[pet.id]
      if (!state.enabled || last === feed || feed.updated === undefined ||
          feed.updated > now || feed.updated + 60_000 <= now ||
          (access && access[pet.runtime] !== epochs[pet.runtime])) continue
      const base = last?.generation === feed.generation && last.runtime === feed.runtime ? last : undefined
      const done = feed.results.done - (base?.results.done ?? 0)
      const failed = feed.results.failed - (base?.results.failed ?? 0)
      // Expiry, re-renders and unmasking a result are not new work.
      if (base?.updated === feed.updated && !done && !failed && feed.active <= base.active) continue
      // A same-stamp success corrected to failure can arrive just beyond
      // midnight. Replace the result already counted on the earlier day.
      if (done < 0 && failed === -done && base?.updated === feed.updated) {
        const prior = days.findIndex(d => d.id === pet.id && d.last >= now - 60_000 && d.done >= -done)
        const before = days[prior]
        if (before) {
          days[prior] = { ...before, done: before.done + done, failed: before.failed + failed }
          changed = true
          continue
        }
      }
      const index = days.findIndex(d => d.id === pet.id && d.first >= startOfDay(now))
      const old = days[index]
      const day: Day = { id: pet.id, runtime: pet.runtime, generation: pet.generation,
        first: old?.first ?? now, last: now, peak: Math.max(old?.peak ?? 0, feed.active),
        done: Math.max(0, (old?.done ?? 0) + done), failed: Math.max(0, (old?.failed ?? 0) + failed) }
      if (index < 0) days.push(day)
      else days[index] = day
      changed = true
    }
    return changed ? { ...state, days } : state
  }
}
