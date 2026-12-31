import { useLayoutEffect, useRef, useState } from 'react'
import { actionPose } from '../../appearance/actions'
import { onCatalogChanged, queryCatalog, type CatalogSnapshot } from '../../appearance/catalog'
import { Fairy } from '../../appearance/Fairy'
import { replyChannel, type ReplyFrame } from '../../pet/replyFrame'
import type { Profile } from '../../profiles/model'
import { beatAt } from '../../runtime/single'
import type { ChatRequest } from './api'
import { choices, replyStream, resolveDirection, type Choice, type Direction } from './directions'

type Stream = ReturnType<typeof replyStream>
interface Performance {
  id: string
  stream: Stream
  read: boolean
}

export function useReplyStage(pet: Profile, allowed: boolean, visible: boolean, exported?: CatalogSnapshot | null) {
  const [enabled, enable] = useState(false)
  const [voice, defer] = useState(false)
  const [list, offer] = useState<Choice[]>()
  const [selected, select] = useState<Direction[]>([])
  const [loading, load] = useState(false)
  const [error, report] = useState('')
  const [frame, show] = useState<ReplyFrame>()
  const stop = useRef<(() => void) | undefined>(undefined)
  const current = useRef<Performance | undefined>(undefined)
  const epoch = useRef(0)
  const serial = useRef(0)
  const active = allowed && enabled
  const look = JSON.stringify([pet.id, pet.revision, pet.generation, pet.appearance, pet.packId, pet.modelSettings])

  function cancel() {
    current.current?.stream.finish()
    current.current = undefined
    stop.current?.()
  }

  useLayoutEffect(() => {
    if (!visible) return cancel()
    const hidden = () => { if (document.hidden) cancel() }
    document.addEventListener('visibilitychange', hidden)
    window.addEventListener('pagehide', cancel)
    return () => {
      document.removeEventListener('visibilitychange', hidden)
      window.removeEventListener('pagehide', cancel)
    }
  }, [visible])

  useLayoutEffect(() => {
    if (!allowed) enable(false)
    if (!active) return
    let unsubscribe: (() => void) | undefined
    const version = ++epoch.current
    function invalidate() {
      epoch.current++
      latest.current = []
      cancel()
      select([])
      offer(undefined)
      report('')
      load(false)
    }
    async function init() {
      try {
        // A solo catalog is immutable. Never query the house in a recipient.
        if (exported === undefined) {
          const off = await onCatalogChanged(() => {
            if (version !== epoch.current) return
            invalidate()
            enable(false)
          })
          if (version !== epoch.current) return off()
          unsubscribe = off
        }
        const snapshot = exported === undefined ? await queryCatalog({ slots: 1 }) : exported
        if (version === epoch.current) offer(snapshot ? choices(snapshot, pet) : [])
      } catch {
        if (version === epoch.current) report('无法核对已发布动作，本次仅发送文字。')
      }
    }
    void init()
    return () => { unsubscribe?.(); invalidate() }
  }, [active, allowed, look, exported?.revision])

  async function toggle(option: Choice) {
    if (!active || loading) return
    cancel()
    report('')
    if (selected.some(item => item.key === option.key)) {
      select(selected.filter(item => item.key !== option.key))
      return
    }
    if (selected.length >= 8) return
    const version = epoch.current
    load(true)
    try {
      const choice = await resolveDirection(option, pet)
      if (version === epoch.current) select([...selected, choice])
    } catch {
      if (version === epoch.current) report('当前形象缺少对应片段，或动作不支持单宠短表演。已跳过。')
    } finally {
      if (version === epoch.current) load(false)
    }
  }

  function perform({ sequence, gaze }: Direction) {
    // One body track owns this surface. Drop collisions, never postpone them.
    if (stop.current) return
    const channel = replyChannel(pet)
    const start = performance.now()
    let timer: number
    const round = ++serial.current
    function release() {
      window.clearTimeout(timer)
      channel?.postMessage(null)
      channel?.close()
      show(undefined)
      stop.current = undefined
    }
    stop.current = release
    function tick() {
      const elapsed = performance.now() - start
      const beat = beatAt(sequence, elapsed)
      if (!beat) return release()
      const delay = Math.ceil(beat.next - elapsed)
      const next: ReplyFrame = { member: 0, sourceId: sequence.sourceId, action: beat.action, round, gaze,
        prop: beat.prop, expires: Date.now() + delay }
      show(next)
      channel?.postMessage(next)
      timer = window.setTimeout(tick, delay)
    }
    tick()
  }

  const latest = useRef<Direction[]>([])
  const timing = useRef(false)
  useLayoutEffect(() => {
    latest.current = active && visible ? selected : []
    timing.current = voice
  }, [active, visible, selected, voice])

  function begin(request: ChatRequest) {
    cancel()
    const locked = latest.current
    if (!request.direct || !locked.length || document.hidden) return
    request.replyActions = locked.map(choice => choice.description)
    const stream = replyStream(locked.length, timing.current, slot => perform(locked[slot]!), () => stop.current?.())
    current.current = { id: request.requestId, stream, read: false }
    return stream
  }
  function reader(id: string) {
    const turn = current.current
    if (!turn || turn.read || turn.id !== id) return
    turn.read = true
    return turn.stream.speech
  }
  function displayed(id?: string, length = 0) {
    const turn = current.current
    if (turn && turn.id === id) turn.stream.visible(length)
  }

  const controls = allowed && <div className="reply-stage">
    {frame && <span className="reply-stage-pet" aria-label="回复动作">
      <Fairy target="reply-stage" instanceId={pet.id} packId={pet.packId} modelSettings={pet.modelSettings ?? undefined}
        revision={pet.revision} size={52} appearance={pet.appearance} pose={actionPose(frame.action)}
        action={frame.action} sourceId={frame.sourceId} gaze={frame.gaze} round={frame.round} />
      {frame.prop && <b>{({ cookie: '🍪', plane: '✈️', star: '⭐' })[frame.prop.kind]}</b>}
    </span>}
    <details>
      <summary>回复动作 · {active ? '已选 ' + selected.length + '/8' : '关闭'}</summary>
      <label><input type="checkbox" checked={enabled} onChange={e => enable(e.target.checked)} />允许这只精灵在直连回复中表演</label>
      {active && <>
        <p>仅本次使用。随消息发送勾选的编号和说明，最多 8 个。更改会停止当前动作。</p>
        <label><input type="checkbox" checked={voice} onChange={e => { cancel(); defer(e.target.checked) }} />
          等到首次手动朗读再表演（仅最新回复）</label>
        {error && <p role="status">{error}</p>}
        {!list && !error && <p>正在核对动作…</p>}
        {list?.length === 0 && <p>当前没有可用的单宠动作，仅发送文字。</p>}
        {list?.map(item => {
          const index = selected.findIndex(entry => entry.key === item.key)
          const chosen = selected[index]
          return <div className="reply-option" key={item.key}>
            <label><input type="checkbox" checked={!!chosen} disabled={loading || (!chosen && selected.length === 8)}
              onChange={() => void toggle(item)} />{chosen && '⟦' + (index + 1) + '⟧ '}{item.description}</label>
            <small>{item.item.sourceKind === 'builtin' ? '内置' : item.item.sourceId} · v{item.item.version}</small>
            {chosen && <button onClick={() => { cancel(); perform(chosen) }}>试演</button>}
          </div>
        })}
      </>}
    </details>
  </div>
  return { controls, begin, cancel, displayed, reader }
}

export type ReplyStage = ReturnType<typeof useReplyStage>
