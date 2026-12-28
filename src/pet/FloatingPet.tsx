import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Desktop } from '../desktop'
import { usePaperCue } from '../play/paperCue'
import type { Pet } from '../preview/model'
import { appNames, type Visual } from '../profiles/model'
import { useVisual } from '../profiles/useProfiles'
import { PackFairy } from '../wardrobe/PackFairy'
import { beginDrag } from './drag'
import { zoneAt, type Zone } from './gesture'
import { useHitMap } from './hitMap'
import { useWindowReaction } from './reactions'
import { feedback, PlayMenu, type Activity } from './Play'
import './play.css'

const dragDistance = 6
interface Props { pet: Pet; host?: Desktop; recording?: boolean }
type Pointer = { pointerId: number; clientX: number; clientY: number }

export function FloatingPet({ pet, host, recording = false }: Props) {
  const { value, failed } = useVisual(pet, host?.profiles)
  const previousScale = useRef<number | undefined>(undefined)
  const [resizeFailed, setResizeFailed] = useState(false)
  useEffect(() => {
    const previous = previousScale.current
    previousScale.current = value.scale
    if (previous === undefined || previous === value.scale || !host?.resize) return
    let live = true
    void host.resize().then(() => { if (live) setResizeFailed(false) })
      .catch(() => { if (live) setResizeFailed(true) })
    return () => { live = false }
  }, [host, value.scale])

  // Never transfer a menu, captured pointer or a delayed callback to a new
  // visual, or allow a pending play action to interrupt a microphone session.
  return <PetSurface key={[pet.id, value.revision, value.appearance, value.packId, recording].join('/')}
    pet={pet} host={host} visual={value} recording={recording} failed={failed || resizeFailed} />
}

function PetSurface({ pet, host, visual, recording, failed }: Props & { visual: Visual; failed: boolean }) {
  const { name, appearance, packId, app, scale } = visual
  const [error, setError] = useState(false)
  const [menu, setMenu] = useState(false)
  const [hidden, setHidden] = useState(document.hidden)
  const [activity, setActivity] = useState<{ kind: Activity; turn: number }>({ kind: 'idle', turn: 0 })
  const compatible = new URLSearchParams(location.search).get('compat') === '1'
  const root = useRef<HTMLElement>(null)
  const origin = useRef<Pointer | null>(null)
  const suppressed = useRef(false)
  const firstClick = useRef<Zone | null | undefined>(undefined)
  const dragging = useRef<(() => void) | undefined>(undefined)
  const size = Math.round(164 * scale)
  const kind = recording ? 'record' : activity.kind
  const occupied = hidden || kind === 'drag' || kind === 'record'
  const cue = usePaperCue(pet.id, menu || hidden || kind !== 'idle')
  const live = useWindowReaction(visual, !host || menu || hidden || !!cue || (kind !== 'idle' && kind !== 'chat'))
  const { pose, action, message, ms } = feedback[kind]
  const fail = useCallback(() => setError(true), [])

  useHitMap(host, root, [name, appearance, packId, app, size, action, cue?.action, live?.action, error, failed].join('/'),
    compatible, fail)

  const play = useCallback((next: Activity) => {
    setActivity(current => ({ kind: next, turn: current.turn + 1 }))
    setMenu(false)
  }, [])

  useEffect(() => {
    if (!ms || hidden) return
    const id = window.setTimeout(() => {
      setActivity(current => current === activity ? { kind: 'idle', turn: current.turn + 1 } : current)
    }, ms)
    return () => window.clearTimeout(id)
  }, [activity, ms, hidden])

  useLayoutEffect(() => {
    if (hidden || (!menu && !recording) || !host?.interaction) return
    void host.interaction(true).catch(fail)
    return () => { void host.interaction?.(false).catch(() => {}) }
  }, [menu, hidden, host, recording, fail])

  useLayoutEffect(() => {
    const invalidate = () => {
      if (origin.current) suppressed.current = true
      origin.current = null
      firstClick.current = undefined
      dragging.current?.()
      dragging.current = undefined
    }
    const visibility = () => {
      setHidden(document.hidden)
      if (document.hidden) {
        invalidate()
        play('idle')
      }
    }
    const dismiss = () => setMenu(false)
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      if (menu) dismiss()
      else if (!dragging.current && !recording) play('idle')
    }
    document.addEventListener('visibilitychange', visibility)
    window.addEventListener('blur', dismiss)
    window.addEventListener('keydown', escape)
    return () => {
      invalidate()
      document.removeEventListener('visibilitychange', visibility)
      window.removeEventListener('blur', dismiss)
      window.removeEventListener('keydown', escape)
    }
  }, [play, menu, recording])

  function drag() {
    if (!host || occupied || menu || dragging.current) return
    firstClick.current = null
    play('drag')
    setError(false)
    dragging.current = beginDrag(host, ok => {
      dragging.current = undefined
      if (!ok) fail()
      play(ok ? 'land' : 'idle')
    })
  }

  function toggle() {
    if (occupied) return
    origin.current = null
    firstClick.current = undefined
    setMenu(previous => !previous)
  }

  function hit(event: { currentTarget: HTMLButtonElement; clientX: number; clientY: number }) {
    const canvas = event.currentTarget.querySelector('canvas')
    return canvas ? zoneAt(canvas, event.clientX, event.clientY) : null
  }

  function moved(event: Pointer) {
    const start = origin.current
    return start && start.pointerId === event.pointerId &&
      Math.hypot(event.clientX - start.clientX, event.clientY - start.clientY) >= dragDistance
  }

  return (
    <main className={'companion ' + appearance + (compatible ? ' compatible' : '')}
      aria-label={name} ref={root}
      onContextMenu={event => { event.preventDefault(); toggle() }}
      style={{ width: Math.max(160, Math.round(176 * scale)), height: size + 36 }}>
      <div className="fairy-stage" style={{ height: size }}>
        <button type="button" className="touch" aria-label={'摸摸' + name + '的头'}
          disabled={occupied || menu} title="摸摸头，双击身体发起聊天，右键玩耍"
          onPointerDown={event => {
            if (event.button !== 0 || !event.isPrimary) return
            suppressed.current = !hit(event)
            origin.current = null
            if (suppressed.current) {
              firstClick.current = null
              return
            }
            const { clientX, clientY, pointerId } = event
            origin.current = { clientX, clientY, pointerId }
            event.currentTarget.setPointerCapture?.(pointerId)
          }}
          onPointerMove={event => {
            if (!event.isPrimary || !(event.buttons & 1) || !moved(event)) return
            origin.current = null
            suppressed.current = true
            drag()
          }}
          onPointerCancel={() => {
            firstClick.current = null
            origin.current = null
            suppressed.current = true
          }}
          onPointerUp={event => {
            if (!event.isPrimary) return
            if (moved(event)) suppressed.current = true
            origin.current = null
          }}
          onKeyDown={event => {
            if (event.key === 'Enter' || event.key === ' ') suppressed.current = false
          }}
          onClick={event => {
            if (suppressed.current || occupied || menu) return
            if (!event.detail) return play('head')
            const zone = hit(event)
            if (event.detail === 1) firstClick.current = zone
            if (zone) play(zone)
          }}
          onDoubleClick={event => {
            if (occupied || menu || suppressed.current || hit(event) !== 'body') return
            if (firstClick.current !== undefined && firstClick.current !== 'body') return
            firstClick.current = null
            play('chat')
            setError(false)
            if (host?.openChat) void host.openChat().catch(fail)
          }}>
          <PackFairy packId={packId} petId={appearance} pose={cue ? 'happy' : live?.pose ?? pose}
            action={cue?.action ?? live?.action ?? action} size={size} />
        </button>
        {!menu && (kind === 'ball' || kind === 'snack') &&
          <i key={activity.turn} aria-hidden="true" className={'fairy-toy fairy-' + kind} />}
        <div className="fairy-message" data-level={live?.level} role="status">{!menu && (cue?.message || live?.message ||
          (kind === 'chat' && (!host?.openChat || error) ? '请在小屋打开对话' : message))}</div>
        {menu && <PlayMenu current={kind} play={play} close={() => setMenu(false)} />}
      </div>
      <div className="badge">
        <span className="fairy-name" title="按住名牌拖动" onMouseDown={event => {
          if (event.button === 0) { event.preventDefault(); drag() }
        }}>{failed || error ? '请回主窗口' : name + ' · ' + appNames[app]}</span>
        <button type="button" className="fairy-toggle" disabled={occupied}
          aria-label={menu ? '关闭玩耍菜单' : '玩一会儿'} aria-expanded={menu} onClick={toggle}>•••</button>
        {host && <button type="button" aria-label={'收起' + name} disabled={!!recording}
          onClick={() => void host.show(pet.id, false).catch(fail)}>×</button>}
      </div>
    </main>
  )
}
