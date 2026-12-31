import { useEffect, useRef, useState, type PointerEvent } from 'react'
import { hotspotAt, type Hotspot } from '../../appearance/hotspots'
import { hitThreshold } from '../../appearance/frame'
import { preview } from './paint'
import { layout } from './sequence'
import { issue, type Art, type Head, type Slot } from './kit'

type Bounds = Pick<Hotspot, 'x' | 'y' | 'width' | 'height'>
type Point = { x: number; y: number }
export function box(a: Point, b: Point): Bounds {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y) }
}
function outline(b: Bounds, color: string, ellipse = false) {
  return <i aria-hidden style={{ left: b.x * 100 + '%', top: b.y * 100 + '%',
    width: b.width * 100 + '%', height: b.height * 100 + '%', borderColor: color, borderRadius: ellipse ? '50%' : 0 }} />
}
function point(e: PointerEvent<HTMLCanvasElement>) {
  const bounds = e.currentTarget.getBoundingClientRect()
  const unit = (n: number) => Math.max(0, Math.min(1, Math.round(n * 1000) / 1000))
  return { x: unit((e.clientX - bounds.left) / bounds.width), y: unit((e.clientY - bounds.top) / bounds.height) }
}

export function Zones({ item, slot, head, visible, change }: {
  item: Art; slot: Slot; head?: Head; visible: boolean; change: (value: Art) => void
}) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const [open, edit] = useState(false)
  const [cursor, seek] = useState(0)
  const [index, choose] = useState(0)
  const [message, show] = useState('')
  const [winner, hit] = useState('')
  const [draft, draw] = useState<Bounds>()
  const start = useRef<Point>(undefined)
  const zones = item.hotspots ?? []
  const zone = zones[index]
  // Keep the fields available when a range is invalid, so it can be repaired.
  const valid = !issue(slot, { ...item, hotspots: undefined })
  const sheet = valid ? layout(item) : undefined
  const first = sheet?.first ?? 0, last = sheet?.last ?? 0
  const frame = Math.max(first, Math.min(cursor, last))
  useEffect(() => {
    start.current = undefined
    draw(undefined)
    hit('')
    show('')
    if (canvas.current && visible && valid)
      return preview(canvas.current, item, show, open ? undefined : head, open ? frame : undefined)
  }, [item, visible, head, valid, frame, open])
  function update(patch: Partial<Hotspot>) {
    change({ ...item, hotspots: zones.map((z, i) => i === index ? { ...z, ...patch } : z) })
  }
  function add() {
    let n = zones.length + 1
    while (zones.some(z => z.id === slot.key + '-' + n)) n++
    choose(zones.length)
    edit(true)
    change({ ...item, hotspots: [...zones, { id: slot.key + '-' + n, action: slot.id, shape: 'ellipse',
      x: .3, y: .2, width: .4, height: .2, base: 'head', priority: 0, accepts: ['touch', 'grip'] }] })
  }
  return <>
    {sheet && <>
      <small>{sheet.originals} 张原画 · 播放 {last - first + 1} 帧 · {sheet.ms ? sheet.ms + ' 毫秒' : '静图'} ·
        展开约 {(sheet.bytes / 1048576).toFixed(2)} MiB · {slot.exit}</small>
      <div className="kit-stage">
        <div className="kit-overlay" data-draw={open || undefined}>
          <canvas ref={canvas} aria-label="当前帧段预览" onPointerDown={e => {
            if (!open || !zone || e.button || !e.isPrimary) return
            start.current = point(e)
            e.currentTarget.setPointerCapture?.(e.pointerId)
          }} onPointerMove={e => {
            if (!open) return
            const p = point(e)
            if (start.current) draw(box(start.current, p))
            const c = e.currentTarget
            const alpha = c.getContext('2d')?.getImageData(Math.floor(p.x * c.width), Math.floor(p.y * c.height), 1, 1).data[3]
            hit(alpha && alpha >= hitThreshold ? hotspotAt(zones, p.x, p.y, slot.id, frame)?.id ?? '普通分区' : '透明点透')
          }} onPointerUp={e => {
            if (!start.current || !e.isPrimary) return
            const b = box(start.current, point(e))
            start.current = undefined
            draw(undefined)
            if (b.width && b.height) update(b)
          }} onLostPointerCapture={() => { start.current = undefined; draw(undefined) }} />
          {open && head && outline(head, '#2051bd')}
          {open && zones.map((z, i) => (z.firstFrame === undefined || frame >= z.firstFrame && frame <= z.lastFrame!) &&
            <span key={i}>{outline(i === index && draft || z, winner === z.id ? '#048551' : i === index ? '#ba481d' : '#8263b8', z.shape === 'ellipse')}</span>)}
        </div>
        {message && <p role="alert">{message}</p>}
      </div>
    </>}
    <label className="fs-check"><input type="checkbox" checked={open} onChange={e => edit(e.target.checked)} />逐帧标定局部热区（{zones.length}）</label>
    {open && <>
      <small>在图上拖出选区。蓝框是头部安全区，橙框是编辑项。命中优先级高者，同级以列表顺序为准。</small>
      <label>播放帧 {frame}<input type="range" min={first} max={last} value={frame} onChange={e => seek(+e.target.value)} /></label>
      <output>当前命中 · {winner || '移入画面查看'}</output>
      <div className="fs-row">
        {zones.map((z, i) => <button key={i} type="button" aria-pressed={i === index} onClick={() => choose(i)}>{z.id || '未命名'} · {z.priority}</button>)}
        <button type="button" disabled={zones.length >= 64} onClick={add}>新增热区</button>
      </div>
      {zone && <>
        <div className="kit-fields">
          <label>热区编号<input maxLength={64} value={zone.id} onChange={e => update({ id: e.target.value })} /></label>
          <label>形状<select value={zone.shape} onChange={e => update({ shape: e.target.value as Hotspot['shape'] })}>
            <option value="ellipse">椭圆</option><option value="rect">矩形</option></select></label>
          <label>基础分区<select value={zone.base} onChange={e => update({ base: e.target.value as Hotspot['base'] })}>
            <option value="head">头部</option><option value="body">身体</option></select></label>
          {(['x','y','width','height','priority'] as const).map((k,i) => <label key={k}>{['左','上','宽','高','优先级'][i]}
            <input type="number" step={i === 4 ? 1 : .001} min={0} max={i === 4 ? 255 : 1}
              value={zone[k]} onChange={e => update({ [k]: +e.target.value })} /></label>)}
        </div>
        <div className="fs-row">{(['touch','grip','prop'] as const).map((kind,i) =>
          <label key={kind}><input type="checkbox" checked={zone.accepts.includes(kind)}
            onChange={e => update({ accepts: e.target.checked ? [...zone.accepts, kind] : zone.accepts.filter(k => k !== kind) })} />
            {['触摸','抓取','道具'][i]}</label>)}</div>
        <label><input type="checkbox" checked={zone.firstFrame !== undefined} onChange={e => update({
          firstFrame: e.target.checked ? frame : undefined, lastFrame: e.target.checked ? frame : undefined,
        })} />限制播放帧段</label>
        {zone.firstFrame !== undefined && <div className="kit-fields">
          <label>热区首帧<input type="number" min={first} max={last} value={zone.firstFrame} onChange={e => update({ firstFrame: +e.target.value })} /></label>
          <label>热区末帧<input type="number" min={first} max={last} value={zone.lastFrame} onChange={e => update({ lastFrame: +e.target.value })} /></label>
        </div>}
        <button type="button" onClick={() => { choose(0); change({ ...item, hotspots: zones.filter((_, i) => i !== index) }) }}>移除此热区</button>
      </>}
    </>}
  </>
}
