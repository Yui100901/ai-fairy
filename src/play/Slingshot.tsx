import { memo, useLayoutEffect, useRef, useState, type PointerEvent } from 'react'
import { Fairy } from '../appearance/Fairy'
import { petLabel, type Profile } from '../profiles/model'
import { Playroom, useStill, type Players } from './Playroom'
import { catcher, field, launch, localPoint, maxPull, pointAt, pull, rest, type Flight, type Point } from './throw'
import './slingshot.css'

export function Slingshot({ pets, open, reduced, close }: Players) {
  const [chosen, choose] = useState(pets[0]?.id)
  const target = pets.find(p => p.id === chosen && p.enabled)
  const still = useStill(reduced)
  // Starting or recalling a desktop opening must not carry over a throw.
  const key = target && JSON.stringify([target.id, target.generation, target.appearance,
    target.packId, open.includes(target.id)])
  return <Playroom title="抛纸团" close={close}>
    {pets.length === 1 && target ? <p>接球搭档 · <bdi>{target.name}</bdi></p> : <label>接球搭档
      <select value={target?.id ?? ''} onChange={event => choose(event.target.value)}>
        {!target && <option value="">请选择空闲精灵</option>}
        {pets.filter(p => p.enabled).map(p => <option key={p.id} value={p.id}>{petLabel(p, pets)}</option>)}
      </select>
    </label>}
    {target
      ? <Field key={key} pet={target} still={still} />
      : <p role="status">搭档暂时不在，等它空闲或换一只试试。</p>}
  </Playroom>
}

const Receiver = memo(function Receiver({ pet, catching, still }: { pet: Profile; catching: boolean; still: boolean }) {
  return <div className="sling-receiver" style={{ left: catcher / field.width * 100 + '%' }}>
    <Fairy target="slingshot" instanceId={pet.id} appearance={pet.appearance} packId={pet.packId}
      modelSettings={pet.modelSettings ?? undefined} pose={catching ? 'happy' : 'listening'}
      action={catching ? 'playing' : 'listening'} size={136} still={still} />
  </div>
})

type Ball =
  | { phase: 'ready' }
  | { phase: 'pull'; from: Point; origin: Point; draw: Point }
  | { phase: 'flight'; arc: Flight; start: number }
  | { phase: 'caught' | 'miss'; at: Point }

function position(point: Point) {
  return { left: point.x / field.width * 100 + '%', top: point.y / field.height * 100 + '%' }
}

function land(arc: Flight): Ball {
  return { phase: arc.caught ? 'caught' : 'miss', at: pointAt(arc, arc.seconds) }
}

const ready: Ball = { phase: 'ready' }
function Field({ pet, still }: { pet: Profile; still: boolean }) {
  const [ball, set] = useState<Ball>(ready)
  const board = useRef<HTMLDivElement>(null)
  const paper = useRef<HTMLButtonElement>(null)
  const pointer = useRef<number>(undefined)
  function release() {
    const id = pointer.current
    pointer.current = undefined
    if (id !== undefined && paper.current?.hasPointerCapture(id)) paper.current.releasePointerCapture(id)
  }
  function cancel() { release(); set(ready) }

  useLayoutEffect(() => {
    window.addEventListener('blur', cancel)
    window.addEventListener('pagehide', cancel)
    return () => {
      window.removeEventListener('blur', cancel)
      window.removeEventListener('pagehide', cancel)
      release()
    }
  }, [])
  useLayoutEffect(() => {
    if (ball.phase === 'caught' || ball.phase === 'miss') {
      const timer = window.setTimeout(() => set(ready), 1200)
      return () => window.clearTimeout(timer)
    }
    if (ball.phase !== 'flight') return
    const { arc, start } = ball
    if (still) { set(land(arc)); return }
    // Update only the paper during flight; don't redraw a whole 3D preview
    // on every frame. A new grab or a new round retires this clock.
    let frame: number
    const step = () => {
      const elapsed = (performance.now() - start) / 1000
      if (elapsed >= arc.seconds) { set(land(arc)); return }
      if (paper.current) Object.assign(paper.current.style, position(pointAt(arc, elapsed)))
      frame = window.requestAnimationFrame(step)
    }
    step()
    return () => window.cancelAnimationFrame(frame)
  }, [ball, still])

  const point = (event: PointerEvent) => localPoint(board.current!.getBoundingClientRect(), event.clientX, event.clientY)
  function grab(event: PointerEvent<HTMLButtonElement>) {
    if (event.button !== 0 || pointer.current !== undefined) return
    const from = point(event)
    if (!from) return
    let origin = rest
    if (ball.phase === 'flight') {
      const elapsed = (performance.now() - ball.start) / 1000
      if (elapsed >= ball.arc.seconds) return
      origin = pointAt(ball.arc, elapsed)
    } else if (ball.phase !== 'ready') return
    event.currentTarget.setPointerCapture(event.pointerId)
    pointer.current = event.pointerId
    set({ phase: 'pull', origin, from, draw: { x: 0, y: 0 } })
  }
  function fire(origin: Point, draw: Point) {
    const arc = launch(origin, draw)
    set(!arc ? ready : still ? land(arc) : { phase: 'flight', arc, start: performance.now() })
  }
  function move(event: PointerEvent, finish = false) {
    if (ball.phase !== 'pull' || pointer.current !== event.pointerId) return
    const to = point(event)
    if (!to) return cancel()
    const draw = pull(ball.from, to)
    if (finish) { release(); fire(ball.origin, draw) }
    else set({ ...ball, draw })
  }
  const lost = (event: PointerEvent) => { if (pointer.current === event.pointerId) cancel() }
  const aim = ball.phase === 'pull' ? launch(ball.origin, ball.draw) : undefined
  const drawn = ball.phase === 'pull' ? {
    x: Math.max(22, Math.min(field.width - 22, ball.origin.x + ball.draw.x)),
    y: Math.max(22, Math.min(field.height - 22, ball.origin.y + ball.draw.y)),
  } : undefined
  // While flying, only the frame callback owns these style properties.
  // Explicitly restoring them on cancel also resets a half-finished arc.
  const at = ball.phase === 'flight' ? undefined : position(drawn ?? ('at' in ball ? ball.at : rest))
  const message = ball.phase === 'pull' ? '力度 ' + Math.round(Math.hypot(ball.draw.x, ball.draw.y) / maxPull * 100) + '%'
    : ball.phase === 'flight' ? '接住！' : ball.phase === 'caught' ? pet.name + '接到啦！'
    : ball.phase === 'miss' ? '没接住，再试一次吧。' : '按住纸团，朝左轻拉后松开。'
  return <>
    <p>向投掷方向的反面拉，拉得越远，力度越大。{still ? '减动时直接显示结果。' : '飞行中按住纸团，还能抢回来再抛。'}</p>
    <div ref={board} className="sling-board" data-phase={ball.phase} style={{ aspectRatio: field.width + '/' + field.height }}>
      <Receiver pet={pet} still={still} catching={ball.phase === 'caught'} />
      {ball.phase === 'pull' && <span className="sling-ring" style={position(ball.origin)} />}
      {aim && [.2, .4, .6, .8, 1].map(fraction =>
        <i key={fraction} className="sling-guide" style={position(pointAt(aim, fraction * aim.seconds))} />)}
      <button ref={paper} className="sling-paper" style={at} aria-label="纸团"
        disabled={ball.phase === 'caught' || ball.phase === 'miss'}
        onPointerDown={grab} onPointerMove={event => move(event)} onPointerUp={event => move(event, true)}
        onPointerCancel={lost} onLostPointerCapture={lost}
        onClick={event => { if (!event.detail && ball.phase === 'ready') fire(rest, { x: -78, y: 0 }) }} />
    </div>
    <p role="status">{message}</p>
    <div className="play-tools">
      <button onClick={() => fire(rest, { x: -78, y: 0 })} disabled={ball.phase !== 'ready'}>试投一次</button>
      <button onClick={cancel} disabled={ball.phase === 'ready'}>收回纸团</button>
    </div>
  </>
}
