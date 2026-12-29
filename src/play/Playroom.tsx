import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { Profile } from '../profiles/model'
import './playroom.css'

export interface Players {
  pets: Profile[]
  open: string[]
  reduced?: boolean
  close: () => void
}

export function useStill(reduced?: boolean) {
  const [media] = useState(() => window.matchMedia?.('(prefers-reduced-motion: reduce)'))
  const [still, set] = useState(!!media?.matches)
  useEffect(() => {
    const refresh = () => set(!!media?.matches)
    media?.addEventListener('change', refresh)
    return () => media?.removeEventListener('change', refresh)
  }, [media])
  return !!reduced || still
}

// Manual play stays in the room. Closing the dialog releases all clocks,
// renderers and gesture state without touching any native window.
export function Playroom({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])
  useEffect(() => {
    const hidden = () => { if (document.hidden) close() }
    document.addEventListener('visibilitychange', hidden)
    hidden()
    return () => document.removeEventListener('visibilitychange', hidden)
  }, [close])
  return <dialog ref={ref} className="editor codex playroom" aria-label={title}
    onCancel={event => { event.preventDefault(); close() }}>
    <div className="editor-heading">
      <h2>{title}</h2>
      <button type="button" aria-label={'关闭' + title} onClick={close}>×</button>
    </div>
    {children}
  </dialog>
}
