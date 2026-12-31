import { useEffect, useMemo, useRef, useState } from 'react'
import { isTauri } from '@tauri-apps/api/core'
import { useSimulation, unavailable } from '../../psychology/debugger/runTrial'
import { useTossPlan, type TossInput } from '../../play/tossSimulation'
import { interactionFor } from '../../appearance/interactions'
import { hotspotAt } from '../../appearance/hotspots'
import { hitThreshold } from '../../appearance/frame'
import { gestures, trace, resolveStep, type Gesture, type Step } from './gestureTrace'
import { preview } from './paint'
import { layout } from './sequence'
import type { Artwork } from './kit'

export function Rehearsal({ art, visible }: { art: Artwork; visible: boolean }) {
  const [gesture, choose] = useState<Gesture>('slow')
  const [run, play] = useState(false)
  const [step, seek] = useState(0)
  const [label, report] = useState('')
  const [target, hit] = useState('')
  const canvas = useRef<HTMLCanvasElement>(null)
  const { simulate, cancel, error } = useSimulation()
  const [result, store] = useState<{ input: { gesture: 'slow' | 'rapid' }; steps: Step[] }>()
  const touch = useMemo(() => visible && (gesture === 'slow' || gesture === 'rapid')
    ? { gesture } as const : undefined, [visible, gesture])
  useEffect(() => {
    if (!touch || !isTauri()) return
    simulate(touch, reply => store({ input: touch, steps: reply.gesture ?? [] }))
    return cancel
  }, [touch, simulate, cancel])
  const request = useMemo<TossInput | undefined>(() => visible && ['gentle', 'heavy', 'shake', 'grab'].includes(gesture)
    ? { preset: 'normal', side: 'bounce', speed: gesture === 'gentle' ? 0 : 1100, height: gesture === 'gentle' ? 20 : 420 }
    : undefined, [visible, gesture])
  const response = useTossPlan(request)
  const log = useMemo(() => touch ? result?.input === touch ? result.steps : [] : trace(gesture, response?.plan?.stages),
    [touch, result, gesture, response])
  const current = log[step] ?? log[0] ?? { stage: 'idle', ms: 0, note: '' }
  const next = log[step + 1]
  const { item, key, reason } = resolveStep(art, current.stage)
  const frame = item ? layout(item).first : 0
  useEffect(() => {
    if (!visible || !next) { play(false); return }
    if (!run) return
    // Each tick advances to an event boundary. Long quiet gaps are compressed.
    const timer = window.setTimeout(() => seek(step + 1), Math.min(1300, Math.max(300, next.ms - current.ms)))
    return () => window.clearTimeout(timer)
  }, [next, run, step, current, visible])
  useEffect(() => {
    report('')
    hit('')
    if (canvas.current && visible && item) return preview(canvas.current, item, report, undefined, frame)
  }, [visible, item, current, frame])
  return <div className="as-card">
    <strong>离线手势试演 · 原件</strong>
    <small>按事件推进虚拟时间，压缩等待。只看各阶段首帧，移动指针检查热区。不会播放声音或移动桌面窗口。</small>
    <label>手势脚本<select value={gesture} onChange={e => { play(false); seek(0); choose(e.target.value as Gesture) }}>
      {Object.entries(gestures).map(([value, name]) => <option key={value} value={value}>{name}</option>)}
    </select></label>
    {!log.length ? <p role="status">{!isTauri() ? unavailable : error || '正在试算…'}</p> : <>
    {request && !response && <small>正在试算轨迹…</small>}
    {response?.error && <small role="status">{response.error}仅展示松手前的手势。</small>}
    <div className="fs-row">
      <button type="button" onClick={() => { if (!next) seek(0); play(!run) }}>{run ? '暂停试演' : '播放手势'}</button>
      <button type="button" disabled={!next} onClick={() => { play(false); seek(step + 1) }}>下一步</button>
      <button type="button" onClick={() => { play(false); seek(0) }}>从头查看</button>
    </div>
    {item && <div className="kit-stage"><canvas ref={canvas} aria-label="试演姿势" onPointerMove={e => {
      const c = e.currentTarget, r = c.getBoundingClientRect()
      const x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height
      const alpha = c.getContext('2d')?.getImageData(Math.floor(x * c.width), Math.floor(y * c.height), 1, 1).data[3]
      const spot = key === (interactionFor(current.stage)?.id ?? 'core:idle') && hotspotAt(item.hotspots ?? [], x, y, key, frame)
      hit(alpha && alpha >= hitThreshold ? spot && spot.id || '普通分区' : '透明点透')
    }} /></div>}
    <output>{step + 1}/{log.length} · {current.ms} 毫秒 · {interactionFor(current.stage)?.name ?? '待机'} · {current.note}
      {current.expires !== undefined && ' · 到期 ' + current.expires + ' 毫秒'}</output>
    <small>实际动作 {key} · {label || reason}{target && ' · 命中 ' + target}</small>
    </>}
  </div>
}
