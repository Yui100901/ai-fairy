import type { Question } from './StoryChoice'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { CatalogItem } from '../appearance/catalog'
import type { Desktop } from '../desktop'
import type { Visual } from '../profiles/model'
import { useEnvironment } from '../runtime/environment'
import { beatAt, permitted, prepareSingle, reference, validReference, type ActionRef, type SingleInput, type SingleSequence } from '../runtime/single'

type Items = Map<ActionRef, CatalogItem | null>
interface Take { sequence: SingleSequence; member: number; start: number; round: number }

export function usePublishedPins(visual: Visual, desktop: Desktop | undefined, menu: boolean, blocked: boolean, hovered = false) {
  const env = useEnvironment()
  const key = JSON.stringify([visual.id, visual.revision, visual.packId, visual.modelSettings, visual.shortcuts])
  const [items, set] = useState<Items>(new Map())
  const [issue, warn] = useState('')
  const [reading, busy] = useState(false)
  const [current, play] = useState<Take>()
  const [clock, tick] = useState(0)
  const token = useRef(0)
  const read = desktop?.shortcut
  const watch = desktop?.watchCatalog
  const [epoch, refresh] = useState(0)
  const [subscription, listen] = useState<'pending' | 'ready' | 'failed'>('pending')
  const external = !!visual.shortcuts?.some(validReference)
  const [offers, activateOffers] = useState(false)
  const interested = external && !!watch && (menu || !!current || offers)
  useLayoutEffect(() => {
    if (!watch || !interested) return
    let live = true
    let dispose: (() => void) | undefined
    // Observe the catalog before looking up labels. A withdrawal must
    // invalidate the in-flight resolve even if the menu is still open.
    void watch(change => {
      if (!live) return
      ++token.current
      set(new Map())
      busy(false)
      if (change.removed) play(undefined)
      refresh(n => n + 1)
    }).then(off => {
      if (live) {
        dispose = off
        listen('ready')
      } else off()
    }).catch(() => { if (live) listen('failed') })
    return () => { live = false; dispose?.(); listen('pending') }
  }, [watch, interested])

  useLayoutEffect(() => {
    if (menu || blocked) play(undefined)
    return () => { ++token.current }
  }, [menu, blocked, key])
  useLayoutEffect(() => { play(undefined) }, [key])
  useEffect(() => {
    busy(false)
    warn('')
    if ((!menu && !offers) || blocked || (interested && subscription !== 'ready')) {
      if (menu && interested && subscription === 'failed') {
        warn('未能监听动作库，请重新打开菜单。内置动作仍可使用。')
        set(new Map(visual.shortcuts?.filter(validReference).map(id => [id, null] as const)))
      } else set(previous => previous.size ? new Map() : previous)
      return
    }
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
  }, [key, read, menu, blocked, epoch, interested, subscription, offers])

  // Offer only a known, permitted shortcut. Re-read its revision just as for
  // manual playback. Withdrawing a library invalidates both paths.
  function invitation(hotspot: string) {
    if (!offers || blocked || menu || current || reading || !read) return
    for (const [id, item] of items) {
      if (item?.composite?.segments[0]?.choice?.receive?.idleHotspot === hotspot) return id
    }
  }
  async function invite(id: ActionRef, hotspot: string, valid: () => boolean) {
    if (!read || !valid() || invitation(hotspot) !== id) return
    const request = ++token.current
    const active = () => request === token.current && valid() && env.visible()
    try {
      const item = await read(id, visual.revision)
      if (!active() || item.version !== items.get(id)?.version || reference(item) !== id ||
        item.composite?.segments[0]?.choice?.receive?.idleHotspot !== hotspot) return
      const sequence = await prepareSingle(item, visual, 'shortcut', false, desktop?.resolveSingle)
      if (!active()) return
      const start = env.now()
      tick(start)
      play({ sequence, member: 0, start, round: request })
    } catch { /* A busy or unavailable invitation is dropped, never retried. */ }
  }

  async function start(id: ActionRef, member: number, close: () => void) {
    if (reading || !read || blocked || !menu || !env.visible() || (interested && subscription !== 'ready')) return
    const version = items.get(id)?.version
    if (version == null) return
    const request = ++token.current
    busy(true)
    warn('')
    try {
      const item = await read(id, visual.revision)
      if (request !== token.current) return
      if (item.version !== version || reference(item) !== id) throw new Error('动作已更新，请重开菜单')
      const fallback = item.composite?.segments.some(s => s.choice?.receive)
      const sequence = await prepareSingle(item, visual, 'shortcut', fallback, desktop?.resolveSingle)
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
  const elapsed = current ? clock - current.start : 0
  const segment = current?.sequence.path?.find(s => elapsed >= s.start && elapsed < s.end)
  function submit(input: SingleInput) {
    if (!current || !segment || blocked || menu || !env.visible()) return
    const sequence = current.sequence.respond?.(segment.id, env.now() - current.start, input)
    if (sequence) play(previous => previous?.round === current.round ? { ...previous, sequence } : previous)
  }
  const choice = segment?.choice
  const binding = current?.sequence.receipt?.(elapsed)
  const question: Question | undefined = current && segment && choice && frame && elapsed >= segment.start + choice.atMs &&
    elapsed < segment.start + choice.atMs + choice.durationMs
    ? { key: 'shortcut/' + current.round + '/' + segment.id, choice, answer: answer => submit({ answer }),
      receive: binding && { ...binding, member: current.member, accept: () => submit({ receive: binding.hotspot }) } } : undefined
  useEffect(() => { if (hovered) submit({ near: true }) }, [hovered, segment?.id, current?.round])
  const stop = useCallback(() => play(undefined), [])
  return { frame, reading, issue, start, items, stop, question, activateOffers, invitation, invite }
}
