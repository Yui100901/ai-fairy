import { useEffect, useRef, useState, type PointerEvent } from 'react'
import { Fairy } from '../appearance/Fairy'
import { petLabel, type Profile } from '../profiles/model'
import { Playroom, useStill, type Players } from './Playroom'
import './gathering.css'

const shows = {
  meal: { label: '围坐开饭', lines: ['开饭啦！', '先尝尝这个', '好香呀！', '再来一点', '给你留一份', '吃饱啦！'] },
  stage: { label: '轮流表演', lines: ['我先来！', '看我的！', '跟上节拍', '轮到我啦', '再来一次', '一起谢幕！'] },
}
type Show = keyof typeof shows

// Track originals by identity, never by name, look, order or copy count.
// Only a previously visible desktop guest leaves on recall. An independent
// pet that was already at home can join without opening a native window.
const guest = (p: Profile, open: string[]) => ({
  id: p.id, generation: p.generation, visible: open.includes(p.id),
})
type Guest = ReturnType<typeof guest>

export function Gathering({ pets, open, reduced, close }: Players) {
  const available = pets.filter(p => p.enabled)
  const [picked, pick] = useState(() => available.slice(0, 3).map(p => guest(p, open)))
  const [show, start] = useState<Show>()
  const still = useStill(reduced)
  const cast: Profile[] = []
  const seats: Guest[] = []
  for (const selected of picked) {
    const pet = available.find(p => p.id === selected.id && p.generation === selected.generation)
    if (!pet || (selected.visible && !open.includes(pet.id))) continue
    cast.push(pet)
    seats.push(guest(pet, open))
  }
  if (picked.length !== seats.length || seats.some((p, i) => p.visible !== picked[i]?.visible)) pick(seats)
  if (show && seats.length < 2) start(undefined)
  const leave = (id: string) => pick(seats.filter(p => p.id !== id))

  return <Playroom title="小屋聚会" close={close}>
    <fieldset className="gather-roster">
      <legend>选 2–3 只空闲精灵 · 已选 {cast.length} 只</legend>
      {available.map(p => {
        const checked = cast.includes(p)
        return <label key={p.id}>
          <input type="checkbox" checked={checked} disabled={!checked && seats.length >= 3}
            onChange={() => checked ? leave(p.id) : pick([...seats, guest(p, open)])} />
          {petLabel(p, pets)}
        </label>
      })}
    </fieldset>
    {show ? <Table show={show} cast={cast} roster={pets} leave={leave} still={still} finish={() => start(undefined)} />
      : <>
        <p role="status">{cast.length < 2 ? '至少选两只空闲的独立精灵才能开场。' : '在小屋里围坐一桌，桌面上的位置会保持不变。'}</p>
        <div className="play-tools">
          {(['meal', 'stage'] as const).map(key =>
            <button key={key} disabled={cast.length < 2} onClick={() => start(key)}>{shows[key].label}</button>)}
        </div>
      </>}
  </Playroom>
}

interface TableProps {
  show: Show
  cast: Profile[]
  roster: Profile[]
  leave: (id: string) => void
  still: boolean
  finish: () => void
}

function Table({ show, cast, roster, leave, still, finish }: TableProps) {
  const [beat, setBeat] = useState(0)
  const [paused, pause] = useState(false)
  const { label, lines } = shows[show]
  const last = beat === lines.length - 1
  const speaker = beat % cast.length
  // The whole table shares one clock. A changed guest list never resets it.
  useEffect(() => {
    if (paused || still) return
    const timer = window.setInterval(() => setBeat(b => b + 1), 1800)
    return () => window.clearInterval(timer)
  }, [paused, still])
  useEffect(() => { if (beat >= lines.length) finish() }, [beat, lines.length, finish])
  return <>
    <p>取消勾选或把精灵拖出场地即可离席，剩下一只时自动散场。</p>
    <div className={'gather-table ' + show} data-still={still || paused} role="group" aria-label={label}>
      <div className="gather-center" aria-hidden="true">
        {show === 'meal' ? <><i /><i /><i /></> : '✦'}
      </div>
      {cast.map((p, index) => <Seat key={p.id} pet={p} name={petLabel(p, roster)}
        active={speaker === index || last} still={still || paused} leave={() => leave(p.id)} />)}
    </div>
    <p role="status">{paused ? '已暂停' : last ? '大家' : petLabel(cast[speaker]!, roster)} · {lines[beat]}</p>
    <div className="play-tools">
      <button onClick={finish}>结束聚会</button>
      {still
        ? <button onClick={() => { pause(false); setBeat(b => b + 1) }}>{last ? '谢幕' : '下一拍'}</button>
        : <button onClick={() => pause(!paused)}>{paused ? '继续聚会' : '暂停聚会'}</button>}
    </div>
  </>
}

function Seat({ pet, name, active, still, leave }: {
  pet: Profile; name: string; active: boolean; still: boolean; leave: () => void
}) {
  const drag = useRef<{ pointer: number; x: number; y: number }>(undefined)
  function reset(event: PointerEvent<HTMLDivElement>) {
    if (drag.current?.pointer !== event.pointerId) return
    drag.current = undefined
    event.currentTarget.style.removeProperty('transform')
  }
  return <div className={'gather-seat ' + pet.appearance} data-active={active} title={'拖走' + name}
    onPointerDown={event => {
      if (event.button !== 0 || drag.current) return
      event.currentTarget.setPointerCapture(event.pointerId)
      drag.current = { pointer: event.pointerId, x: event.clientX, y: event.clientY }
    }}
    onPointerMove={event => {
      const start = drag.current
      if (!start || start.pointer !== event.pointerId) return
      event.currentTarget.style.transform = 'translate(' + (event.clientX - start.x) + 'px,' + (event.clientY - start.y) + 'px)'
    }}
    onPointerCancel={reset} onLostPointerCapture={reset}
    onPointerUp={event => {
      if (drag.current?.pointer !== event.pointerId) return
      reset(event)
      const bounds = event.currentTarget.parentElement!.getBoundingClientRect()
      if (event.clientX < bounds.left || event.clientX > bounds.right ||
          event.clientY < bounds.top || event.clientY > bounds.bottom) leave()
    }}>
    <Fairy target="gathering" instanceId={pet.id} appearance={pet.appearance}
      packId={pet.packId} modelSettings={pet.modelSettings ?? undefined}
      pose={active ? 'happy' : 'listening'} action={active ? 'playing' : 'listening'} size={118} still={still} />
    <span>{name}</span>
  </div>
}
