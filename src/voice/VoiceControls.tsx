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
  if (view) return <div role="status" className="chat-notice">
    <span>{view.address ? '' : '发给'}{view.label} · {view.phase === 'requesting' ? '等待授权…'
      : view.phase === 'transcribing' ? '本地转写中…' : <Clock start={view.start} />}</span>
    <button onClick={() => cancel()}>{view.phase === 'transcribing' ? '取消转写' : '取消录音'} Esc</button>
  </div>
  return notice ? <div role="status" className="chat-notice">{notice}</div> : null
}

export function VoiceButton({ mic, locked, allowSend, destination, label = '按住说话' }: {
  label?: string
  mic: Microphone
  locked: boolean
  allowSend: boolean
  destination: () => Parameters<Microphone['press']>[1]
}) {
  return <button type="button" className="hold-voice" disabled={locked}
    aria-disabled={locked || !!mic.view}
    onContextMenu={event => event.preventDefault()}
    onPointerDown={event => {
      if (event.button !== 0 || mic.view || locked) return
      // The active thread can unmount when the user chooses another pet.
      // Keep the matching release on the stable dialog instead of this button.
      event.currentTarget.closest('dialog')?.setPointerCapture?.(event.pointerId)
      void mic.press(event.pointerId, destination(), allowSend)
    }}
    onKeyDown={event => {
      if (event.key !== ' ' && event.key !== 'Enter') return
      event.preventDefault()
      if (!event.repeat) void mic.press(event.key, destination(), allowSend)
    }}>{label}</button>
}
