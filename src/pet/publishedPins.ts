import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { CatalogItem } from '../appearance/catalog'
import type { Desktop } from '../desktop'
import type { Visual } from '../profiles/model'
import { useEnvironment } from '../runtime/environment'
import { beatAt, permitted, prepareSingle, reference, validReference, type ActionRef, type SingleSequence } from '../runtime/single'

type Items = Map<ActionRef, CatalogItem | null>
interface Take { sequence: SingleSequence; member: number; start: number; round: number }

export function usePublishedPins(visual: Visual, desktop: Desktop | undefined, menu: boolean, blocked: boolean) {
  const env = useEnvironment()
  const key = JSON.stringify([visual.id, visual.revision, visual.packId, visual.modelSettings, visual.shortcuts])
  const [items, set] = useState<Items>(new Map())
  const [issue, warn] = useState('')
  const [reading, busy] = useState(false)
  const [current, play] = useState<Take>()
  const [clock, tick] = useState(0)
  const token = useRef(0)
  const read = desktop?.shortcut

  useLayoutEffect(() => {
    if (menu || blocked) play(undefined)
    return () => { ++token.current }
  }, [menu, blocked, key])
  useLayoutEffect(() => { play(undefined) }, [key])
  useEffect(() => {
    busy(false)
    warn('')
    if (!menu || blocked) return
    const requests = visual.shortcuts?.filter(validReference)
    if (!requests?.length) return
    let live = true
    set(new Map())
    void Promise.all(requests.map(async id => {
      let item: CatalogItem | null = null
      try {
        const result = await read?.(id, visual.revision)
        if (result && reference(result) === id && permitted(result, 'shortcut')) item = result
      } catch { /* A removed library keeps its place in the menu. */ }
      return [id, item] as const
    })).then(results => { if (live) set(new Map(results)) })
    return () => { live = false }
  }, [key, read, menu, blocked])

  async function start(id: ActionRef, member: number, close: () => void) {
    if (reading || !read || blocked || !menu || !env.visible()) return
    const version = items.get(id)?.version
    if (version == null) return
    const request = ++token.current
    busy(true)
    warn('')
    try {
      const item = await read(id, visual.revision)
      if (request !== token.current) return
      if (item.version !== version || reference(item) !== id) throw new Error('动作已更新，请重开菜单')
      const sequence = await prepareSingle(item, visual, 'shortcut', false, desktop?.resolveSingle)
      if (request !== token.current || !env.visible()) return
      close()
      const start = env.now()
      tick(start)
      play({ sequence, member, start, round: request })
    } catch (error) {
      if (request === token.current) warn(error instanceof Error ? error.message : '动作已失效，请重新选择')
    } finally {
      if (request === token.current) busy(false)
    }
  }
  const beat = current && beatAt(current.sequence, clock - current.start)
  useEffect(() => {
    if (!current) return
    if (!beat) { play(undefined); return }
    const timer = env.delay(() => tick(env.now()), Math.max(0, current.start + beat.next - env.now()))
    return () => env.cancel(timer)
  }, [env, current, beat?.next])
  const frame = current && beat && !menu && !blocked ? {
    ...beat, sourceId: current.sequence.sourceId, member: current.member, round: current.round,
  } : undefined
  const stop = useCallback(() => play(undefined), [])
  return { frame, reading, issue, start, items, stop }
}
