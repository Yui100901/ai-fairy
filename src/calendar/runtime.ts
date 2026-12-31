import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Profile } from '../profiles/model'
import type { ActionRef } from '../runtime/single'
import type { Occasion } from '../runtime/presenter'
import type { Settings } from '../social/model'
import { permitted, prepareSingle, reference, validReference } from '../runtime/single'
import { queryCatalog } from '../appearance/catalog'
import { decode, due, permitted as permittedPlan, record, type Diary, type Plan } from './clock'

export function useDiary(key = 'house', solo?: string) {
  const storage = 'ai-fairy:calendar:v1:' + key
  const read = () => {
    try {
      const raw = localStorage.getItem(storage)
      return { raw, book: decode(raw, solo) }
    } catch { return undefined }
  }
  const [snapshot, update] = useState(read)
  useEffect(() => {
    function refresh(e: StorageEvent) { if (!e.key || e.key === storage) update(read()) }
    window.addEventListener('storage', refresh)
    return () => window.removeEventListener('storage', refresh)
  }, [storage, solo])
  function save(value: Diary) {
    try {
      if (snapshot && localStorage.getItem(storage) === snapshot.raw) {
        const raw = JSON.stringify(value)
        const book = decode(raw, solo)
        localStorage.setItem(storage, raw)
        update({ raw, book })
        return true
      }
      update(read())
    } catch { update(undefined) }
    return false
  }
  return { book: snapshot?.book, save, solo, active: !!snapshot?.book.plans.some(p => p.enabled) }
}
export type Calendar = ReturnType<typeof useDiary>

// Editing a plan changes "since". Recording its occurrence changes only
// "through", so a successful claim cannot revoke its own running sequence.
const reminderKey = (plan: Plan) => JSON.stringify([plan.id, plan.since])

export function reminderTargets(diary: Calendar, settings?: Settings) {
  const targets = new Map<string, string[]>()
  if (diary.solo || (settings && settings.config.pauseUntil * 1000 > Date.now())) return targets
  for (const plan of diary.book?.plans ?? []) {
    // Programs already run through the native story coordinator.
    if (!plan.enabled || plan.program || !permittedPlan(plan, settings)) continue
    const ids = [plan.target, plan.partner].filter(Boolean)
    if (!ids.some(id => settings?.config.pets[id]?.paused)) targets.set(reminderKey(plan), ids)
  }
  return targets
}

export async function resolve(plan: Plan, pets: Profile[]) {
  const cast = [plan.target, plan.partner].filter(Boolean).map(id => pets.find(p => p.id === id))
  if (!cast.every((p): p is Profile => !!p)) throw Error('精灵不在小屋')
  if (!validReference(plan.action)) return cast.map(p => ({ id: p.id, sequence: undefined }))
  const item = (await queryCatalog({ entry: 'rule', slots: 1 })).items.find(i => reference(i) === plan.action && permitted(i, 'rule'))
  if (!item) throw Error('动作已下架')
  return Promise.all(cast.map(async p => ({ id: p.id, sequence: await prepareSingle(item, p, 'rule') })))
}

interface Runtime {
  diary: Calendar
  pets: Profile[]
  settings?: Settings
  busy: boolean
  story?: (key: ActionRef, ids: string[], claim: () => boolean) => Promise<boolean>
  eligible?: (id: string) => boolean
  celebrate(event: Occasion, claim: () => boolean): boolean
}
export function useReminders(options: Runtime) {
  const current = useRef(options)
  useLayoutEffect(() => { current.current = options })
  useEffect(() => {
    if (!options.diary.active) return
    let live = true, pending = false
    async function tick() {
      if (pending || !live) return
      const { diary, pets, settings, busy } = current.current
      const { book } = diary
      if (!book) return
      const now = Date.now()
      const items = due(book, now, settings)
      const expired = items.filter(i => i.expired)
      if (expired.length) {
        // One acknowledgement covers the entire backlog from this wake-up.
        diary.save(expired.reduce((next, item) => record(next, item, now), book))
        return
      }
      if (busy || (book.cooldown && now < book.cooldown && now >= book.cooldown - 15000)) return
      for (const item of items) {
        const plan = item.plan
        const ids = [plan.target, plan.partner].filter(Boolean)
        if (ids.some(id => settings?.config.pets[id]?.paused || current.current.eligible?.(id) === false)) continue
        pending = true
        try {
          function claim() {
            const latest = current.current
            const at = Date.now()
            if (!live || latest.busy || latest.diary.book !== book ||
              !due(book!, at, latest.settings).some(i => i.key === item.key && !i.expired) ||
              ids.some(id => latest.eligible?.(id) === false || latest.settings?.config.pets[id]?.paused ||
                latest.pets.find(p => p.id === id)?.revision !== pets.find(p => p.id === id)?.revision)) return false
            return latest.diary.save(record(book!, item, at))
          }
          if (plan.program) {
            if (validReference(plan.action) && await current.current.story?.(plan.action, ids, claim)) return
            continue
          }
          const cast = await resolve(plan, pets)
          const latest = current.current
          if (live && latest.celebrate({ cast, action: plan.action, message: plan.message, ornament: plan.ornament,
            reminder: reminderKey(plan) }, claim)) return
        } catch { /* Missing or revoked actions expire under the same missed policy. */ }
        finally { pending = false }
      }
    }
    const wake = () => void tick()
    const timer = window.setInterval(wake, 5000)
    window.addEventListener('focus', wake)
    document.addEventListener('visibilitychange', wake)
    queueMicrotask(wake)
    return () => {
      live = false
      window.clearInterval(timer)
      window.removeEventListener('focus', wake)
      document.removeEventListener('visibilitychange', wake)
    }
  }, [options.diary.active])
}
