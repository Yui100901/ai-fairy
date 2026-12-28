import { useCallback, useEffect, useRef, useState } from 'react'
import type { Desktop } from '../desktop'
import type { Pet } from '../preview/model'
import { usePreview } from '../preview/usePreview'
import { appNames } from '../profiles/model'
import { useVisual } from '../profiles/useProfiles'
import { PackFairy } from '../wardrobe/PackFairy'
import { useHitMap } from './hitMap'

const dragDistance = 6

export function FloatingPet({ pet, host }: { pet: Pet; host?: Desktop }) {
  const { send, pose } = usePreview()
  const { value, failed: profileFailed } = useVisual(pet, host?.profiles)
  const { name, appearance, app, scale } = value
  const [failed, setFailed] = useState(false)
  const fail = useCallback(() => setFailed(true), [])
  const compatible = new URLSearchParams(location.search).get('compat') === '1'
  const root = useRef<HTMLElement>(null)
  const origin = useRef<{ x: number; y: number } | null>(null)
  const dragged = useRef(false)
  const previousScale = useRef<number | undefined>(undefined)
  const size = Math.round(164 * scale)

  useEffect(() => {
    if (previousScale.current !== undefined && previousScale.current !== scale) {
      void host?.resize?.().catch(fail)
    }
    previousScale.current = scale
  }, [host, scale, fail])

  useHitMap(host, root, [name, appearance, value.packId, app, size, pose, failed, profileFailed].join('/'),
    compatible, fail)

  function drag() {
    if (!host) return
    setFailed(false)
    void host.interaction?.(true).catch(fail)
    void host.drag().catch(fail).finally(() => host.interaction?.(false)).catch(fail)
  }

  return (
    <main className={'companion ' + appearance + (compatible ? ' compatible' : '')}
      aria-label={name} ref={root}
      style={{ width: Math.max(160, Math.round(176 * scale)), height: size + 36 }}>
      <button className="touch" aria-label={'摸摸' + name + '的头'}
        onPointerDown={event => {
          if (event.button !== 0 || !event.isPrimary) return
          dragged.current = false
          origin.current = { x: event.clientX, y: event.clientY }
          event.currentTarget.setPointerCapture?.(event.pointerId)
        }}
        onPointerMove={event => {
          const start = origin.current
          if (!start || !event.isPrimary || !(event.buttons & 1)) return
          if (Math.hypot(event.clientX - start.x, event.clientY - start.y) < dragDistance) return
          origin.current = null
          dragged.current = true
          drag()
        }}
        onPointerCancel={() => { origin.current = null }}
        onPointerUp={() => { origin.current = null }}
        onClick={event => {
          if (!dragged.current || !event.detail) send({ type: 'pet' })
          dragged.current = false
        }}>
        <PackFairy packId={value.packId} petId={appearance} pose={pose} size={size} />
      </button>
      <div className="badge">
        <span title="按住名牌拖动" onMouseDown={event => {
          if (event.button === 0) {
            event.preventDefault()
            drag()
          }
        }}>{failed || profileFailed ? '请回主窗口' : name + ' · ' + appNames[app]}</span>
        {host && <button aria-label={'收起' + name}
          onClick={() => void host.show(pet.id, false).catch(fail)}>×</button>}
      </div>
    </main>
  )
}
