import { useEffect, useState } from 'react'
import { isTauri } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { onCatalogChanged } from '../appearance/catalog'
import type { Profile, Visual } from '../profiles/model'
import type { IdleRecipe } from './idle'
import { loadMind, reportActivity, type LiveMind } from './live'
import { readPsychology } from './repository'
import { resolvePsychology } from './resolve'

// Load configuration on revision changes. Stimuli read current state when
// they occur. No additional timer polls the mind or drives autonomous play.
export function useHouseMinds(pets: Profile[], enabled: boolean) {
  const key = enabled && isTauri() ? JSON.stringify(pets.filter(p => p.enabled).map(p => [p.id,p.revision])) : ''
  const [saved,set] = useState<{key:string; recipes:Map<string,IdleRecipe>}>()
  useEffect(() => {
    if (!key) return
    let generation = 0
    let catalogRevision: number | undefined
    let live = true
    async function refresh() {
      const serial = ++generation
      const recipes = new Map<string,IdleRecipe>()
      await Promise.all(pets.filter(p => p.enabled).map(async pet => {
        const snapshot = await readPsychology(pet.id).catch(() => undefined)
        const effective = snapshot && resolvePsychology(snapshot)
        if (effective && snapshot) recipes.set(pet.id, {
          revision:snapshot.revision, rate:effective.settings.idleRate.value,
          events:[...new Set(effective.module.intents?.map(row => row.on))], catalogRevision,
        })
      }))
      if (live && serial === generation) set({key,recipes})
    }
    const listeners = [listen('desktop-life-changed', refresh), listen('partners-changed', refresh), onCatalogChanged(change => {
      catalogRevision = change.revision
      void refresh()
    })]
    for (const pending of listeners) void pending.catch(() => {})
    void refresh()
    return () => {
      live = false
      for (const pending of listeners) void pending.then(off => off()).catch(() => {})
    }
  }, [key])
  return {loading: !!key && saved?.key !== key, recipes:key && saved?.key === key ? saved.recipes : undefined}
}

export function useWindowMind(visual: Visual, enabled: boolean) {
  const key = enabled && isTauri() ? visual.id + '/' + visual.revision : ''
  const [result,set] = useState<{key:string; mind?:LiveMind}>()
  useEffect(() => {
    if (!key) return
    let serial = 0
    async function refresh() {
      const request = ++serial
      const mind = await loadMind(visual)
      if (serial === request) set({key,mind})
    }
    const listener = listen('desktop-life-changed',refresh)
    void listener.catch(() => {})
    void refresh()
    return () => { ++serial; void listener.then(off => off()).catch(() => {}) }
  }, [key])
  return key && result?.key === key ? result.mind : undefined
}

// This is a lifecycle edge, not a frame callback. The original alone reports
// awake/sleep. Copies share the painted result and never contribute time.
export function useActivity(visual: Visual, mind: LiveMind | undefined, offline: boolean, sleeping: boolean) {
  const revision = mind?.snapshot.revision
  useEffect(() => {
    if (revision === undefined) return
    void reportActivity(visual.revision,revision,offline ? 'offline' : sleeping ? 'sleep' : 'awake')
  },[revision,visual.revision,offline,sleeping])
  useEffect(() => {
    if (revision === undefined) return
    return () => { void reportActivity(visual.revision,revision,'offline') }
  },[revision,visual.revision])
}
