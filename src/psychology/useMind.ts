import { useEffect, useState } from 'react'
import { isTauri } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { onCatalogChanged } from '../appearance/catalog'
import type { Profile, Visual } from '../profiles/model'
import type { IdleRecipe } from '../runtime/scenePlan'
import { loadMind, reportActivity, type LiveMind } from './bridge'

// Load configuration on revision changes. Stimuli read current state when
// they occur. No additional timer polls the mind or drives autonomous play.
export function useHouseMinds(pets: Profile[], enabled: boolean, studioRevision=0) {
  const key = enabled && isTauri() ? JSON.stringify([studioRevision,
    pets.filter(p => p.enabled).map(p => [p.id,p.revision,p.group,p.dialogue,p.behavior])]) : ''
  const [saved,set] = useState<{key:string; recipes:Map<string,IdleRecipe>}>()
  useEffect(() => {
    if (!key) return
    let generation = 0
    let live = true
    async function refresh() {
      const serial = ++generation
      const recipes = new Map<string,IdleRecipe>()
      // Leave headroom for the floating windows sharing the native load
      // semaphore. A large roster must not permanently lose later entries.
      const queue = pets.filter(p => p.enabled)
      async function openNext() {
        while (live && serial === generation) {
          const pet = queue.shift()
          if (!pet) return
          const view = await loadMind(pet, serial > 1)
          if (view) recipes.set(pet.id, {revision:view.revision,idleMs:view.idleMs,catalogRevision:view.catalogRevision})
        }
      }
      await Promise.all([openNext(), openNext()])
      if (live && serial === generation) set({key,recipes})
    }
    const listeners = [listen('desktop-life-changed', refresh), listen('partners-changed', refresh), onCatalogChanged(refresh)]
    const subscriptions: Array<() => void> = []
    for (const pending of listeners) void pending.then(off => {
      if (live) subscriptions.push(off)
      else off()
    }).catch(() => {})
    void refresh()
    return () => {
      live = false
      for (const off of subscriptions) off()
    }
  }, [key])
  return {loading: !!key && saved?.key !== key, recipes:key && saved?.key === key ? saved.recipes : undefined}
}

type Subscription =
  | {status:'detached'|'loading'|'fault'; mind?:undefined}
  | {status:'disabled'|'ready'; mind:LiveMind}

export function useWindowMind(visual: Visual, enabled: boolean):Subscription {
  const key = enabled && isTauri() ? visual.id + '/' + visual.revision : ''
  const [result,set] = useState<{key:string; mind?:LiveMind}>()
  useEffect(() => {
    // Clear only when attaching to a different opening. A broadcast about
    // another original must not detach this window while we refresh.
    set(undefined)
    if (!key) return
    let serial = 0
    async function refresh() {
      if (!mounted) return
      const request = ++serial
      const mind = await loadMind(visual, request > 1)
      if (serial === request) set({key,mind})
    }
    const listeners = [listen('desktop-life-changed',refresh),onCatalogChanged(refresh)]
    let mounted = true
    const subscriptions:Array<()=>void>=[]
    for (const listener of listeners) void listener.then(off => {
      if(mounted) subscriptions.push(off); else off()
    }).catch(() => {})
    void refresh()
    return () => { mounted = false; ++serial; subscriptions.forEach(off=>off()) }
  }, [key])
  if (!key) return {status:'detached'}
  if (result?.key !== key) return {status:'loading'}
  if (!result.mind) return {status:'fault'}
  return {status:result.mind.enabled ? 'ready':'disabled',mind:result.mind}
}

// This is a lifecycle edge, not a frame callback. The original alone reports
// awake/sleep. Copies share the painted result and never contribute time.
export function useActivity(visual: Visual, mind: LiveMind | undefined, offline: boolean, sleeping: boolean) {
  const revision = mind?.revision
  useEffect(() => {
    if (revision === undefined) return
    void reportActivity(visual.revision,revision,offline ? 'offline' : sleeping ? 'sleep' : 'awake')
  },[revision,visual.revision,offline,sleeping])
  useEffect(() => {
    if (revision === undefined) return
    return () => { void reportActivity(visual.revision,revision,'offline') }
  },[revision,visual.revision])
}
