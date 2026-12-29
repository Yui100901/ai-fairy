import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { listen } from '@tauri-apps/api/event'
import { petLabel, type Profile } from '../profiles/model'
import type { Settings } from '../social/model'
import { lunches, minutes, places, samePair, updateJournal, type Card, type Duo, type Journal, type Order } from './journal'
import './travel.css'

interface Context {
  enabled: boolean
  desktop: boolean
  roomHidden?: boolean
  roster: Profile[]
  open: string[]
  busy: boolean
  blocked: string[]
  settings?: Settings
}

interface Encounter { ids: Duo; interaction: number; segment: number }

function ready(context: Context, duo: Duo, automatic = false) {
  const { roster, busy, enabled, settings, desktop, open, blocked } = context
  const config = settings?.config
  if (!enabled || busy || document.querySelector('dialog[open]') || (desktop && !config) || (config && config.pauseUntil * 1000 > Date.now())) return false
  if (automatic && (context.roomHidden || !config || config.mode === 'off' || config.reduced ||
      window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches || !duo.every(id => open.includes(id)))) return false
  if (settings?.pairs.some(p => p.paused && samePair(duo, [p.a, p.b]))) return false
  return duo.every(id => roster.some(p => p.enabled && p.id === id) && !blocked.includes(id) && !config?.pets[id]?.paused)
}

const phrases = (card: Card) => {
  const place = places[card.place]!
  return ['还记得这份' + place.gift + '吗？', place.reply]
}

// Trips are a story in the workbench, never a request to move, hide or
// reconfigure a pet window. Main is the only consumer of visit receipts.
export function useTravel(context: Context) {
  const { roster, desktop, enabled } = context
  const [book, show] = useState<Journal>({ cards: [] })
  const [error, warn] = useState('')
  const [unavailable, fail] = useState(false)
  const [scene, play] = useState<{ card: Card; answering: boolean; automatic: boolean }>()
  const current = useRef({ context, book, scene })
  useLayoutEffect(() => { current.current = { context, book, scene } })
  const update = useCallback((order: Order, automatic = false) => {
    const { context, book, scene } = current.current
    if (!context.enabled) return
    if (order.type === 'visit') {
      const card = book.cards.find(c => c.id === order.id)
      if (!card || scene || document.hidden || !ready(context, card.duo, automatic)) return
    }
    if (order.type === 'start' && (scene || !ready(context, order.duo))) return
    try {
      const result = updateJournal(context.desktop ? localStorage : sessionStorage, context.roster, order)
      show(result.book)
      warn(result.error ?? '')
      fail(false)
      if (result.visit) {
        const next = { card: result.visit, answering: false, automatic }
        current.current.scene = next
        play(next)
      } else if (order.type === 'clear') play(undefined)
    } catch {
      fail(true)
      warn('无法读写旅行记录。请检查本机存储，或清空损坏的记录后再试。')
    }
  }, [])

  // Never prune against the provisional roster during startup or recovery.
  const owners = JSON.stringify(roster.map(p => p.id))
  useLayoutEffect(() => {
    if (enabled) update({ type: 'refresh' })
    else { play(undefined); show({ cards: [] }) }
  }, [enabled, owners, desktop, update])

  const due = book.active?.due
  useEffect(() => {
    if (!enabled || due === undefined || unavailable) return
    let timer: number | undefined
    const check = () => {
      window.clearTimeout(timer)
      const remaining = due - Date.now()
      if (remaining <= 0) update({ type: 'refresh' })
      else timer = window.setTimeout(check, Math.min(remaining, 2_000_000_000))
    }
    check()
    window.addEventListener('focus', check)
    document.addEventListener('visibilitychange', check)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener('focus', check)
      document.removeEventListener('visibilitychange', check)
    }
  }, [enabled, due, unavailable, update])

  const pending = desktop && enabled && !unavailable && book.cards.some(c => !c.visited)
  const last = useRef(-1)
  useEffect(() => {
    if (!pending) return
    let live = true
    let stop: (() => void) | undefined
    void listen<Encounter>('trip-encounter', ({ payload }) => {
      if (!live || !Array.isArray(payload?.ids) || payload.ids.length !== 2 ||
          !Number.isSafeInteger(payload.interaction) || ![0, 1].includes(payload.segment)) return
      const ticket = payload.interaction * 2 + payload.segment
      if (ticket <= last.current) return
      last.current = ticket
      const card = current.current.book.cards.find(c => !c.visited && samePair(c.duo, payload.ids))
      if (card) update({ type: 'visit', id: card.id }, true)
    }).then(off => { if (live) stop = off; else off() }).catch(() => {
      if (live) warn('暂时无法接收桌面相遇，可以在明信片上主动回访。')
    })
    return () => { live = false; stop?.() }
  }, [pending, update])

  const canPlay = !!scene && ready(context, scene.card.duo, scene.automatic)
  useEffect(() => {
    if (!scene) return
    const cancel = () => play(undefined)
    if (!canPlay || document.hidden) { cancel(); return }
    const timer = window.setTimeout(() => {
      play(scene.answering ? undefined : { ...scene, answering: true })
    }, scene.answering ? 3000 : 1700)
    document.addEventListener('visibilitychange', cancel)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', cancel)
    }
  }, [scene, canPlay])

  function cue(id: string) {
    if (!scene || !canPlay) return
    const role = scene.card.duo.indexOf(id)
    if (role < 0) return
    if (role !== Number(scene.answering)) return { action: 'listening', message: '' }
    return { action: scene.answering ? 'happy' : 'playing', message: phrases(scene.card)[role]! }
  }
  return { cue, panel: enabled && <TravelPanel context={context} book={book} error={error}
    unavailable={unavailable} update={update} performing={!!scene} /> }
}

function TravelPanel({ context, book, error, unavailable, update, performing }: {
  context: Context; book: Journal; error: string; unavailable: boolean
  update: (order: Order) => void; performing: boolean
}) {
  const { roster, desktop, settings } = context
  const pets = roster.filter(p => p.enabled)
  const [chosen, choose] = useState<Duo>()
  const [lunch, pack] = useState(0)
  const [duration, plan] = useState(5)
  const [confirm, ask] = useState(false)
  const [expanded, expand] = useState(false)
  const duo: Duo = chosen?.every(id => pets.some(p => p.id === id)) ? chosen : [pets[0]?.id ?? '', pets[1]?.id ?? '']
  const label = (id: string) => {
    const pet = roster.find(p => p.id === id)
    return pet ? petLabel(pet, roster) : '已收回'
  }
  const { active, cards } = book
  const canStart = !performing && !unavailable && ready(context, duo)
  return <details className="trip-panel" onToggle={e => {
    expand(e.currentTarget.open)
    ask(false)
  }}>
    <summary>结伴旅行 <span>{active ? '旅途中' : cards.length ? '明信片 · ' + cards.length : '准备便当'}</span></summary>
    {expanded && <>
      <p>旅行在小屋中进行，随时可以照常召回和操作桌面精灵。{desktop ? '回程后两位伙伴下次在桌面完成互动时，可在小屋交换特产。' : '体验版仅在当前标签页保存。'}</p>
      {error && <p role="alert">{error}</p>}
      {unavailable && <button type="button" onClick={() => update({ type: 'refresh' })}>重试读取</button>}
      {active ? <div className="trip-away">
        <strong>{label(active.duo[0])} 和 {label(active.duo[1])} 正前往{places[active.place]!.name}</strong>
        <p>{lunches[active.lunch]} · 预计 {new Date(active.due).toLocaleTimeString('zh-CN')} 返程</p>
        <button type="button" disabled={unavailable} onClick={() => update({ type: 'return', id: active.id })}>提前返回</button>
      </div> : pets.length < 2 ? <p>先启用两只独立精灵，临时分身不会单独出行。</p> : <>
        <div className="trip-choose">
          {duo.map((id, i) => <label key={i}>{i === 0 ? '出行精灵' : '同行精灵'}
            <select value={id} onChange={e => {
              const selected = e.currentTarget.value
              const other = duo[1 - i]!
              const partner = selected === other ? id : other
              choose(i === 0 ? [selected, partner] : [partner, selected])
            }}>
              {pets.map(p => <option key={p.id} value={p.id}>{label(p.id)}</option>)}
            </select>
          </label>)}
          <label>便当<select value={lunch} onChange={e => pack(Number(e.currentTarget.value))}>
            {lunches.map((name, i) => <option key={name} value={i}>{name}</option>)}
          </select></label>
          <label>时长<select value={duration} onChange={e => plan(Number(e.currentTarget.value))}>
            {minutes.map(m => <option key={m} value={m}>{m} 分钟</option>)}
          </select></label>
        </div>
        <button type="button" className="depart" disabled={!canStart}
          onClick={() => update({ type: 'start', duo, lunch, minutes: duration })}>带上便当出发</button>
        <small>{canStart ? '换一份便当，更容易去不同的地方。' : '请等待伙伴空闲，或检查暂停与勿扰设置。'}</small>
      </>}
      {cards.length > 0 && <>
        <h4>旅行明信片 · 最近 24 张</h4>
        <div className="trip-album">{cards.map(card => {
          const place = places[card.place]!
          const [a, b] = card.duo.map(label)
          const [gift, reply] = phrases(card)
          const bond = settings?.pairs.find(p => samePair(card.duo, [p.a, p.b]))
          const away = active?.duo.some(id => card.duo.includes(id))
          return <article key={card.id} data-lunch={place.meal}>
            <small>{new Date(card.returned).toLocaleDateString('zh-CN')} · {lunches[card.lunch]}</small>
            <h4>{place.name}</h4>
            <p>{place.note}</p>
            <strong>{a} 和 {b}</strong>
            {!!bond?.cards?.length && <small>共同解锁 {bond.cards.length} 张伙伴纪念卡</small>}
            <p>带回了{place.gift}</p>
            {card.visited ? <div className="trip-dialogue">
              <p>{a}「{gift}」</p><p>{b}「{reply}」</p>
            </div> : <button type="button" disabled={unavailable || performing || away || !ready(context, card.duo)}
              onClick={() => update({ type: 'visit', id: card.id })}>主动回访送礼</button>}
          </article>
        })}</div>
      </>}
      {(active || cards.length > 0 || unavailable) && <div className="trip-clear">
        {confirm ? <>
          <p>将取消当前行程并清空所有旅行明信片。伙伴纪念卡和关系分不变。</p>
          <button type="button" onClick={() => { update({ type: 'clear' }); ask(false) }}>确认清空旅行记录</button>
          <button type="button" onClick={() => ask(false)}>保留旅行记录</button>
        </> : <button type="button" onClick={() => ask(true)}>清空旅行记录</button>}
      </div>}
    </>}
  </details>
}
