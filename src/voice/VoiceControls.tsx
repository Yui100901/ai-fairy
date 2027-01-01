import { useEffect, useState } from 'react'
import { limitSeconds } from './api'
import type { Microphone } from './useMicrophone'

function Clock({ start }: { start: number }) {
  const [seconds, set] = useState(0)
  useEffect(() => {
    const timer = window.setInterval(() => set(Math.floor((performance.now() - start) / 1000)), 250)
    return () => window.clearInterval(timer)
  }, [start])
  return <span role="timer">{Math.min(limitSeconds, seconds)} / {limitSeconds} 秒</span>
}

export function VoiceStatus({ mic }: { mic: Microphone }) {
  const { view, notice, cancel } = mic
  if (!view) return notice ? <div role="status" className="chat-notice">{notice}</div> : null
  const target = (view.address ? '' : '发给') + view.label
  const message = view.phase === 'ready'
    ? '本次已允许，请在 30 秒内再次' + (view.address ? '按住点名' : '按住说话')
    : view.phase === 'confirming' || view.phase === 'requesting' ? '等待授权…'
    : view.phase === 'transcribing' ? '本地转写中…' : undefined
  return <div role="status" className="chat-notice" aria-label={message && target + ' · ' + message}>
    <span>{target} · {message ?? <Clock start={view.start} />}</span>
    <button onClick={() => cancel()}>{view.phase === 'transcribing' ? '取消转写' : '取消录音'} Esc</button>
  </div>
}

export function VoiceButton({ mic, locked, allowSend, destination, address = false, label = '按住说话' }: {
  label?: string
  address?: boolean
  mic: Microphone
  locked: boolean
  allowSend: boolean
  destination: () => Parameters<Microphone['press']>[1]
}) {
  const busy = !!mic.view && (mic.view.phase !== 'ready' || !!mic.view.address !== address)
  return <button type="button" className="hold-voice" disabled={locked}
    aria-disabled={locked || busy}
    onContextMenu={event => event.preventDefault()}
    onPointerDown={event => {
      if (event.button !== 0 || busy || locked) return
      // The active thread can unmount when the user chooses another pet.
      // Keep the matching release on the stable dialog instead of this button.
      event.currentTarget.closest('dialog')?.setPointerCapture?.(event.pointerId)
      void mic.press(event.pointerId, destination(), allowSend)
    }}
    onKeyDown={event => {
      if (event.key !== ' ' && event.key !== 'Enter') return
      event.preventDefault()
      if (!event.repeat && !busy && !locked) void mic.press(event.key, destination(), allowSend)
    }}>{label}</button>
}
