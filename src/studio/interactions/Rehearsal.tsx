import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { isTauri } from '@tauri-apps/api/core'
import { useSimulation, unavailable } from '../../psychology/debugger/runTrial'
import { useTossPlan, type TossInput } from '../../play/tossSimulation'
import { hotspotAt, type Hotspot } from '../../appearance/hotspots'
import { hitThreshold } from '../../appearance/frame'
import { canReceive, gestures, gestureFrames, trace, type Gesture, type Step } from './gestureTrace'
import { openFrames, type DrawFrame } from './paint'
import { slots, type Art, type Artwork } from './kit'

export function Rehearsal({ art, visible }: { art: Artwork; visible: boolean }) {
  const [gesture, choose] = useState<Gesture>('slow')
  const [selected, select] = useState('')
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
  const offers = slots.flatMap(slot => (art[slot.id]?.hotspots ?? []).flatMap(zone =>
    zone.accepts.includes('prop') ? [{ slot, zone, value: slot.id + '/' + zone.id }] : []))
  const prop = offers.find(o => o.value === selected) ?? offers[0]
  const zone = prop?.zone
  const log = useMemo(() => {
    if (!visible) return []
    if (touch) return result?.input === touch ? gestureFrames(gesture, art, zone, result.steps) : []
    return gestureFrames(gesture, art, zone, trace(gesture, response?.plan?.stages))
  }, [visible, touch, result, gesture, response, art, zone])
  return <div className="as-card">
    <strong>离线手势试演 · 原件</strong>
    <small>按编排逐帧播放，压缩长等待。移动指针检查热区。不会播放声音或移动桌面窗口。</small>
    <label>手势脚本<select value={gesture} onChange={e => choose(e.target.value as Gesture)}>
      {Object.entries(gestures).map(([value, name]) => <option key={value} value={value}>{name}</option>)}
    </select></label>
    {gesture === 'offer' && (prop ? <label>签收姿势与热区<select value={prop.value}
      onChange={e => select(e.target.value)}>
      {offers.map(o => <option key={o.value} value={o.value}>{o.slot.name} · {o.zone.id}</option>)}
    </select></label> : <small>未设置道具热区，只演示按钮与超时。</small>)}
    {request && !response && <small>正在试算轨迹…</small>}
    {response?.error && <small role="status">{response.error}仅展示松手前的手势。</small>}
    {visible && (!log.length
      ? <p role="status">{!isTauri() ? unavailable : error || '正在试算…'}</p>
      : <FramePlayer key={gesture === 'offer' ? prop?.value ?? gesture : gesture} log={log} zone={zone} />)}
  </div>
}

function FramePlayer({ log, zone }: { log: ReturnType<typeof gestureFrames>; zone?: Hotspot }) {
  const [run, play] = useState(false)
  const [cursor, seek] = useState(0)
  const [painter, prepare] = useState<{ item: Art; draw: DrawFrame }>()
  const [error, report] = useState('')
  const [target, hit] = useState('')
  const [available, allow] = useState(false)
  const canvas = useRef<HTMLCanvasElement>(null)
  const step = Math.min(cursor, log.length - 1)
  const current = log[step]!
  const next = log[step + 1]
  const event = log.findIndex(s => s.step > current.step)
  const { item, key, frame } = current
  const ready = !!item && painter?.item === item
  function jump(to: number) {
    play(false)
    seek(to)
  }
  useLayoutEffect(() => {
    prepare(undefined)
    report('')
    const c = canvas.current
    if (!c || !item) return
    const close = openFrames(c, item, report, draw => prepare({ item, draw }))
    return () => { close(); c.width = 0 }
  }, [item])
  useLayoutEffect(() => {
    hit('')
    allow(false)
    if (!ready) return
    try {
      const ctx = painter.draw(frame)
      if (current.receiving && zone) {
        const pixels = ctx.getImageData(0, 0, ctx.canvas.width, ctx.canvas.height)
        allow(canReceive(current, zone, pixels))
      }
      report('')
    } catch {
      report('无法读取本帧，已停用命中检查')
    }
  }, [ready, painter, current, frame, zone])
  useEffect(() => {
    if (!next) { play(false); return }
    if (!run || item && !ready && !error) return
    const timer = window.setTimeout(() => seek(step + 1), Math.min(1300, next.ms - current.ms))
    return () => window.clearTimeout(timer)
  }, [next, run, step, current, item, ready, error])
  return <>
    <div className="fs-row">
      <button type="button" onClick={() => { if (!next) seek(0); play(!run) }}>{run ? '暂停试演' : '播放手势'}</button>
      <button type="button" disabled={step === 0} onClick={() => jump(step - 1)}>上一帧</button>
      <button type="button" disabled={!next} onClick={() => jump(step + 1)}>下一帧</button>
      <button type="button" disabled={event < 0} onClick={() => jump(event)}>下一步</button>
      <button type="button" onClick={() => jump(0)}>从头查看</button>
    </div>
    <label>手势进度<input type="range" min={0} max={log.length - 1} value={step} onChange={e => jump(+e.target.value)} /></label>
    {item && <div className="kit-stage"><canvas ref={canvas} aria-label="试演姿势" onPointerLeave={() => hit('')} onPointerMove={e => {
      if (!ready || error) return
      const c = e.currentTarget, r = c.getBoundingClientRect()
      const x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height
      const alpha = c.getContext('2d')?.getImageData(Math.floor(x * c.width), Math.floor(y * c.height), 1, 1).data[3]
      const spot = key === current.id && hotspotAt(item.hotspots ?? [], x, y, key, frame)
      hit(alpha && alpha >= hitThreshold ? spot && spot.id || '普通分区' : '透明点透')
    }} /></div>}
    <output>{step + 1}/{log.length} · {current.ms} 毫秒 · {current.name} · {current.note}
      {current.receiving && (available ? ' · 可签收 ' + zone?.id : zone && ' · 本帧无有效签收点')}
      {current.expires !== undefined && ' · 到期 ' + current.expires + ' 毫秒'}</output>
    <small>实际动作 {key} · {error || current.reason}{ready && ' · 播放帧 ' + frame + '（' + current.first + '–' + current.last + '） · 原画 ' + current.original}
      {target && ' · 命中 ' + target}</small>
  </>
}
