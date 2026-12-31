import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Profile } from '../profiles/model'
import type { ActionRef } from '../runtime/single'
import type { Occasion } from '../runtime/presenter'
import type { Settings } from '../social/model'
import { permitted, prepareSingle, reference, validReference } from '../runtime/single'
import { claim, draftOf, editDiary, nativeCalendar, onChange, openDiary, watch, type Offer } from './client'
import { queryCatalog } from '../appearance/catalog'
import { permitted as permittedPlan, type Diary, type Plan } from './clock'

export function useDiary(key = 'house', solo?: string) {
  const native = nativeCalendar()
  const [book, update] = useState<Diary | undefined>(native ? undefined : { revision: 0, plans: [] })
  const [failed, fail] = useState(false)
  const latest = useRef(0)
  const apply = (next: Diary) => {
    if (next.revision < latest.current) return
    latest.current = next.revision
    update(next)
    fail(false)
  }
  useEffect(() => {
    if (!native) return
    let live = true
    latest.current = 0
    update(undefined)
    const refresh = (revision: number) => {
      if (live && revision > latest.current) void openDiary().then(next => {
        if (live) apply(next)
      }, () => { if (live) fail(true) })
    }
    const listener = onChange(refresh)
    void listener.then(async () => {
      if (!live) return
      const initial = await openDiary(key)
      if (live) apply(initial)
    }).catch(() => { if (live) fail(true) })
    return () => {
      live = false
      void listener.then(stop => stop()).catch(() => {})
    }
  }, [key, native])
  async function change(command: Parameters<typeof editDiary>[1]) {
    if (!native || !book) return false
    try {
      apply(await editDiary(book.revision, command))
      return true
    } catch {
      try { apply(await openDiary()) } catch { fail(true) }
      return false
    }
  }
  return { book, solo, native, failed, fail,
    save: (id: string, plan?: Plan) => change(plan ? { type: 'put', entry: draftOf(plan) } : { type: 'delete', id }),
    dismiss: () => change({ type: 'dismiss' }),
    active: native && !failed && !!book?.plans.some(p => p.enabled) }
}
export type Calendar = ReturnType<typeof useDiary>

// Editing a plan changes "since". Recording its occurrence changes only
// "through", so a successful claim cannot revoke its own running sequence.
const reminderKey = (plan: Plan) => JSON.stringify([plan.id, plan.since, plan.target, plan.action, plan.rest])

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
  if (plan.rest?.bubble || !validReference(plan.action)) return cast.map(p => ({ id: p.id, sequence: undefined }))
  const item = (await queryCatalog({ entry: 'rule', slots: 1 })).items.find(i => reference(i) === plan.action && permitted(i, 'rule'))
  if (!item) throw Error('动作已下架')
  return Promise.all(cast.map(async p => ({ id: p.id, sequence: await prepareSingle(item, p, 'rule') })))
}

interface Runtime {
  diary: Calendar
  pets: Profile[]
  settings?: Settings
  busy: boolean
  story?: (key: ActionRef, ids: string[], claim: () => Promise<boolean>) => Promise<boolean>
  remind?: (pet: Profile, text: string, until: number) => (() => void) | undefined
  eligible?: (id: string) => boolean
  celebrate(event: Occasion, claim: () => Promise<boolean>): boolean | Promise<boolean>
}

// The only input here is a versioned native offer, after original-window
// acceptance. No clock, catch-up, routing or delivery ledger in this hook.
export function useReminders(options: Runtime) {
  const current = useRef(options)
  const voice = useRef<{ key: string; stop: () => void } | undefined>(undefined)
  useLayoutEffect(() => {
    current.current = options
    if (voice.current && (options.busy || !options.diary.book?.plans.some(p => p.enabled && reminderKey(p) === voice.current?.key))) {
      voice.current.stop()
      voice.current = undefined
    }
  })
  useEffect(() => {
    if (!options.diary.active) return
    let live = true
    async function present(offer: Offer) {
      const { pets, diary } = current.current
      const plan = diary.book?.plans.find(p => p.id === offer.id)
      let replied = false
      try {
        if (!plan) return
        const ids = [plan.target, plan.partner].filter(Boolean)
        const ready = () => {
          const latest = current.current
          return live && !latest.busy && latest.diary.book?.revision === offer.revision &&
            ids.length === offer.actors.length && ids.every((id, index) =>
              latest.pets.some(p => p.id === id && p.enabled && p.revision === offer.actors[index]) &&
              latest.eligible?.(id) !== false)
        }
        async function accept() {
          if (replied || !ready()) return false
          replied = true
          const committed = await claim(offer.ticket, true)
          return live && committed
        }
        if (!ready()) return
        if (plan.program) {
          if (validReference(plan.action)) await current.current.story?.(plan.action, ids, accept)
          return
        }
        let action = plan.rest?.bubble ? 'idle' : plan.action
        const cast = await resolve(plan, pets).catch(() => {
          action = 'idle'
          return ids.map(id => ({ id }))
        })
        if (!ready()) return
        const key = reminderKey(plan)
        const shown = await current.current.celebrate({ cast, action, message: plan.message,
          ornament: plan.rest?.bubble ? 'none' : plan.ornament, reminder: key }, accept)
        if (shown && live && offer.voiceUntil && !current.current.busy &&
          current.current.diary.book?.plans.some(p => p.enabled && reminderKey(p) === key)) {
          const pet = pets.find(p => p.id === plan.target)
          const stop = pet && current.current.remind?.(pet, '休息一下吧。', offer.voiceUntil)
          if (stop) voice.current = { key, stop }
        }
      } finally {
        if (live && !replied) await claim(offer.ticket, false)
      }
    }
    const stop = watch(offer => { void present(offer).catch(() => {}) }, () => current.current.diary.fail(true))
    return () => { live = false; stop(); voice.current?.stop(); voice.current = undefined }
  }, [options.diary.active])
}
