import { openChannel } from '../runtime/channel'
import { useEffect, useRef, useState } from 'react'
import { DiagnosticPanel, diagnosticTarget } from './DiagnosticPanel'
import type { PetId } from '../preview/model'
import type { Profile } from '../profiles/model'

// Module state is private to a WebView. One integer per window, no per-frame
// IPC, disk writes, names, recordings or background reporting.
let count = 0
export function painted() { count++ }
const channel = 'ai-fairy:draw-count:v1'
export function useFrameMeter(id?: PetId) {
  useEffect(() => {
    if (!id) return
    let bus: BroadcastChannel
    try { bus = openChannel(channel) } catch { return }
    const target = diagnosticTarget(bus, id)
    bus.onmessage = ({ data }) => {
      if (Number.isSafeInteger(data?.query)) {
        bus.postMessage({ ticket: data.query, id, count, hidden: document.hidden })
      } else if (data) target.receive(data)
    }
    return () => { target.cancel(); bus.close() }
  }, [id])
}

interface Reading { count: number; hidden: boolean }
export function FrameMeter({ pets, open }: { pets: Profile[]; open: PetId[] }) {
  const bus = useRef<BroadcastChannel | undefined>(undefined)
  const ticket = useRef(0)
  const [readings, set] = useState<Partial<Record<PetId, Reading>>>({})
  const [expanded, expand] = useState(false)
  const [available, mark] = useState(true)
  function close() {
    ticket.current++
    bus.current?.close()
    bus.current = undefined
  }
  useEffect(() => close, [])
  function sample() {
    close()
    set({})
    try {
      const client = openChannel(channel)
      bus.current = client
      client.onmessage = ({ data }) => {
        if (client !== bus.current || data?.ticket !== ticket.current ||
          !pets.some(p => p.id === data.id) || !Number.isSafeInteger(data.count) ||
          data.count < 0 || typeof data.hidden !== 'boolean') return
        set(old => ({ ...old, [data.id]: { count: data.count, hidden: data.hidden } }))
      }
      client.postMessage({ query: ticket.current })
      mark(true)
    } catch { mark(false) }
  }

  return <details className="voice-components" onToggle={e => {
    expand(e.currentTarget.open)
    if (e.currentTarget.open) sample()
    else close()
  }}>
    <summary>绘制计数</summary>
    <section aria-label="桌面小窗绘制次数">
      <p>按窗口累计，重新召唤会重置。收起会销毁小窗。无响应时无法判断绘制是否停止。</p>
      {pets.map(pet => {
        const read = readings[pet.id]
        return <p key={pet.id}><bdi>{pet.name}</bdi> · {!open.includes(pet.id)
          ? '已收起' : read ? (read.hidden ? '后台' : '可见') + ' · ' + read.count + ' 帧' : '尚无响应'}</p>
      })}
      {!available && <p>当前环境不支持窗口通信。</p>}
      <button onClick={sample}>刷新计数</button>
    </section>
    {expanded && available && <DiagnosticPanel open={open} channel={channel} />}
  </details>
}
