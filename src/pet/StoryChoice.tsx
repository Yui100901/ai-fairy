import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import type { TimedChoice } from '../appearance/actionProtocol'
import type { StoryApi, StoryFrame, Input, Ticket } from '../play/story'
import { receiptAt } from '../runtime/single'
import { visibleFrame } from '../social/firstFrame'
import './story.css'

export interface Question {
  key: string
  choice: TimedChoice
  answer: (id: string | null) => void
  receive?: { member: number; hotspot: string; action: string; accept: () => void }
}
export function StoryChoice({ question }: { question: Question }) {
  const { choice, answer } = question
  const locked = useRef(false)
  const group = useRef<HTMLDivElement>(null)
  const [done, setDone] = useState(false)
  function submit(id: string | null) {
    if (locked.current) return
    locked.current = true
    setDone(true)
    answer(id)
  }
  useLayoutEffect(() => { group.current?.querySelector('button')?.focus() }, [])
  return <div className="fairy-choice" role="group" tabIndex={-1} aria-label={choice.question} ref={group}
    onKeyDown={event => {
      if (event.repeat || event.altKey || event.ctrlKey || event.metaKey) return
      const option = choice.options[Number(event.key) - 1]
      if (event.key === 'Escape') submit(null)
      else if (option) submit(option.id)
      else return
      event.preventDefault()
      event.stopPropagation()
    }}>
    <strong>{choice.question}</strong>
    {choice.options.map((option, index) => <button type="button" key={option.id} aria-keyshortcuts={String(index + 1)}
      disabled={done} onClick={() => submit(option.id)}>{index + 1} · {option.label}</button>)}
    <button type="button" disabled={done} aria-keyshortcuts="Escape" onClick={() => submit(null)}>跳过</button>
  </div>
}

// Idle windows have one wake listener and no timer. Each receipt carries the
// exact ticket of the rendered frame. Busy windows refuse, including when
// another cast member is still preparing or this role is between relay legs.
export function useStory(api: StoryApi | undefined, revision: number, root: RefObject<HTMLElement | null>,
  blocked: boolean, hovered: boolean) {
  const [frame, draw] = useState<StoryFrame>()
  const input = useRef<(msg: Input, ticket?: Ticket) => void>(() => {})
  const busy = useRef(blocked)
  const near = useRef(hovered)
  useLayoutEffect(() => {
    busy.current = blocked
    near.current = hovered
    if (blocked) input.current({ kind: 'refuse' })
  }, [blocked, hovered])
  useEffect(() => {
    if (!api) return
    let live = true
    let generation = 0
    let stop: (() => void) | undefined
    let timer: number | undefined
    let current: StoryFrame | null = null
    let opening: { session: number; interrupted: boolean } | undefined
    let running = false
    let queue: Input | undefined
    let answering = false
    let shown = false
    let approached = false
    const refuse = (ticket: Ticket) => {
      void api.poll(ticket.session, { ticket, input: { kind: 'refuse' } }).catch(() => {})
    }
    const submit = (msg: Input, ticket?: Ticket) => {
      // The first poll has no ticket yet. Remember a brief interruption
      // until the host supplies the exact reservation we can refuse.
      if (opening && msg.kind === 'refuse') opening.interrupted = true
      if (!current || (ticket && (ticket.session !== current.ticket.session || ticket.segment !== current.ticket.segment ||
        ticket.round !== current.ticket.round))) return
      if (msg.kind === 'refuse') {
        const { ticket } = current
        generation++
        current = null
        window.clearTimeout(timer)
        refuse(ticket)
        draw(undefined)
        return
      }
      if (msg.kind === 'answer' || msg.kind === 'receive') {
        if (answering || !current.segment?.choice) return
        answering = true
      }
      if (!queue) queue = msg
      if (!running) void run(current.ticket.session, generation)
    }
    input.current = submit
    async function run(session: number, version: number) {
      if (!live || version !== generation) return
      window.clearTimeout(timer)
      running = true
      let action = queue
      queue = undefined
      if (!action && current?.segment) {
        const visible = !!visibleFrame(root.current)
        const elapsed = current.elapsed
        if (elapsed === null && visible) action = { kind: 'ready' }
        if (elapsed !== null) {
          if (elapsed < current.segment.durationMs && visible) shown = true
          if (elapsed >= current.segment.durationMs) action = { kind: shown && visible ? 'done' : 'refuse' }
          else if (near.current && !approached) { approached = true; action = { kind: 'near' } }
        }
      }
      const first = opening
      const next = await api!.poll(session, action && current ? { ticket: current.ticket, input: action } : undefined)
        .catch(() => null)
      if (!live || version !== generation) {
        // Later polls already had a ticket when the previous round stopped.
        if (first && next?.ticket.session === session) refuse(next.ticket)
        return
      }
      opening = undefined
      running = false
      if (action?.kind === 'answer' || action?.kind === 'receive') answering = false
      if (next?.ticket.round !== current?.ticket.round) {
        answering = shown = approached = false
        queue = undefined
      }
      current = next
      if (next && (first?.interrupted || next.revision !== revision || busy.current || document.hidden)) {
        return submit({ kind: 'refuse' })
      }
      draw(next ?? undefined)
      if (next) timer = window.setTimeout(() => void run(session, version), queue ? 0 : 80)
    }
    void api.watch(session => {
      if (!live || !Number.isSafeInteger(session) || current?.ticket.session === session || opening?.session === session) return
      opening = { session, interrupted: busy.current || document.hidden }
      current = null
      answering = false
      draw(undefined)
      queue = undefined
      void run(session, ++generation)
    }).then(off => { if (live) stop = off; else off() }).catch(() => {})
    return () => {
      live = false
      stop?.()
      window.clearTimeout(timer)
      if (current) refuse(current.ticket)
      input.current = () => {}
      draw(undefined)
    }
  }, [api, revision, root])

  const current = blocked ? undefined : frame
  const part = current?.segment
  // A reserved segment can arrive before the other windows are ready.
  if (!part || !current || current.elapsed === null) return { active: !!current }
  const elapsed = current.elapsed
  const active = part.steps.filter(s => elapsed >= s.atMs && elapsed < s.atMs + s.durationMs)
  const body = active.find(s => s.kind === 'body')?.action
  const choice = part.choice
  const binding = receiptAt(choice, elapsed, body)
  const { session, round } = current.ticket
  const question: Question | undefined = choice && choice.atMs <= elapsed && elapsed < choice.atMs + choice.durationMs
    ? { key: session + '/' + round, choice, answer: id => input.current({ kind: 'answer', id }, current.ticket),
      receive: binding && { ...binding, member: 0,
        accept: () => input.current({ kind: 'receive', hotspot: binding.hotspot }, current.ticket) } }
    : undefined
  const prop = active.find(s => s.kind === 'prop' && s.prop)
  const frameProp = prop?.prop && { kind: prop.prop, at: prop.atMs, duration: prop.durationMs }
  return { active: true, question, frame: {
    action: body ?? 'core:idle' as const,
    message: active.find(s => s.kind === 'dialogue')?.text,
    sourceId: current.source, member: 0, round, prop: frameProp,
  } }
}
