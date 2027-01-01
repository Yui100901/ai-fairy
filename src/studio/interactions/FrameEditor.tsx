import { useLayoutEffect, useRef, useState, type PointerEvent, type RefObject } from 'react'
import { hotspotAt, type Hotspot } from '../../appearance/hotspots'
import { hitThreshold } from '../../appearance/frame'
import type { Bounds } from './silhouette'
import { partById, type Part } from './parts'
import { adopt, capacity, checkZone, duplicate, freeId, inFrame, rowNotes, sources, uses, type ZoneNote } from './zoneDraft'
import { useRecognition } from './useRecognition'
import { ZoneFields, type CopyTargets } from './ZoneFields'
import './kit.css'

type Point = { x: number; y: number }
const modes = { draw: '画框', move: '移动', resize: '缩放', try: '试触' }
type Mode = keyof typeof modes
function outline(b: Bounds, color: string, ellipse = false, dashed = false) {
  return <i aria-hidden style={{ left: b.x * 100 + '%', top: b.y * 100 + '%',
    width: b.width * 100 + '%', height: b.height * 100 + '%', borderColor: color,
    borderStyle: dashed ? 'dashed' : 'solid', borderRadius: ellipse ? '50%' : 0 }} />
}
function point(e: PointerEvent<HTMLCanvasElement>) {
  const bounds = e.currentTarget.getBoundingClientRect()
  const unit = (n: number) => Math.max(0, Math.min(1, Math.round(n * 1000) / 1000))
  return { x: unit((e.clientX - bounds.left) / bounds.width), y: unit((e.clientY - bounds.top) / bounds.height) }
}
export function box(a: Point, b: Point): Bounds {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y) }
}
function drag(mode: Mode, zone: Hotspot, a: Point, b: Point): Bounds {
  const { x, y, width, height } = zone
  if (mode === 'draw') return box(a, b)
  if (mode === 'move') return {
    x: Math.max(0, Math.min(1 - width, x + b.x - a.x)), y: Math.max(0, Math.min(1 - height, y + b.y - a.y)), width, height,
  }
  return { x, y, width: b.x - x, height: b.y - y }
}

interface Props extends CopyTargets {
  canvasRef: RefObject<HTMLCanvasElement | null>
  ready: boolean
  action: string
  frame: number
  first: number
  last: number
  frameScoped?: boolean
  head?: Bounds
  mirrored?: boolean
  zones: readonly Hotspot[]
  reserved?: readonly string[]
  reservedIds?: readonly string[]
  partOptions?: readonly Part[]
  notes?: readonly ZoneNote[]
  parts?: Readonly<Record<string, string>>
  onChange: (zones: Hotspot[], notes: ZoneNote[]) => void
  onParts?: (pairs: Record<string, string>) => void
}

// The caller decodes and paints the clean current frame on this canvas.
// Outlines are DOM siblings. Neither sampling nor export can include them.
export function FrameEditor({ canvasRef, ready, action, frame, first, last, frameScoped, head, mirrored, zones,
  notes: saved, parts, reserved = [], reservedIds = [], partOptions = [], onChange, onParts, targets, onCopy }: Props) {
  const [selection, choose] = useState(0)
  const [mode, setMode] = useState<Mode>('draw')
  const [probe, show] = useState<{ point: Point; visible: boolean }>()
  const [draft, draw] = useState<Bounds>()
  const start = useRef<{ point: Point; pointer: number }>(undefined)
  const local = useRef(new WeakMap<Hotspot, ZoneNote>())
  const notes = rowNotes(zones, zones.map((z, i) => saved?.[i] ?? local.current.get(z)), parts)
  const index = Math.min(selection, Math.max(zones.length - 1, 0))
  const zone = zones[index], note = notes[index]
  const taken = [...reserved, ...reservedIds, ...zones.flatMap((z, i) => i === index ? [] : [z.id])]
  const used = zone ? [...taken, zone.id] : taken
  // Spatial regions share the id namespace but have their own quota.
  const available = capacity - reserved.length - zones.length
  const active = (z: Hotspot) => inFrame(z, action, frame)
  const existing = new Set(zones.flatMap((z, i) => active(z) ? [notes[i]!.partId ?? z.id] : []))
  const single = !(frameScoped ?? (first !== last || first !== 0))
  const recognition = useRecognition({ canvasRef, ready, action, frame, mirrored, existing, available, accept: choices => {
    const accepted = adopt(choices, action, used, single ? undefined : frame)
    commit([...zones, ...accepted.zones], [...notes, ...accepted.notes], zones.length)
  } })

  function commit(next: Hotspot[], meta: ZoneNote[], selected = index) {
    recognition.clear()
    choose(selected)
    next.forEach((z, i) => local.current.set(z, meta[i]!))
    onChange(next, meta)
    onParts?.(Object.fromEntries(next.flatMap((z, i) => meta[i]?.partId ? [[z.id, meta[i].partId!]] : [])))
  }
  function update(patch: Partial<Hotspot>, annotation?: Partial<ZoneNote>) {
    if (!note || note.locked && annotation?.locked !== false) return
    commit(zones.map((z, i) => i === index ? { ...z, ...patch } : z),
      notes.map((n, i) => i === index ? { ...n, source: annotation?.locked === undefined ? 'manual' : n.source, ...annotation } : n))
  }
  function add() {
    const id = freeId((action.split(':')[1] ?? 'zone') + '-' + (zones.length + 1), used)
    commit([...zones, { id, action, shape: 'ellipse', x: .3, y: .2, width: .4, height: .2,
      base: 'head', priority: 0, accepts: ['touch', 'grip'], ...(!single && { firstFrame: frame, lastFrame: frame }) }],
    [...notes, { source: 'manual', locked: false }], zones.length)
    setMode('draw')
  }
  function reset() { start.current = undefined; draw(undefined) }
  useLayoutEffect(() => { reset(); show(undefined) }, [frame, action, ready, mode])
  useLayoutEffect(reset, [index])
  const canEdit = ready && zone && active(zone) && !note?.locked && mode !== 'try'
  function sample(e: PointerEvent<HTMLCanvasElement>) {
    const p = point(e)
    const c = e.currentTarget
    try {
      const alpha = c.getContext('2d')?.getImageData(Math.floor(p.x * c.width), Math.floor(p.y * c.height), 1, 1).data[3]
      const visible = (alpha ?? 0) >= hitThreshold
      show({ point: p, visible })
      return visible ? hotspotAt(zones, p.x, p.y, action, frame) : undefined
    } catch { show(undefined) }
  }
  const winner = probe?.visible && hotspotAt(zones, probe.point.x, probe.point.y, action, frame)
  const origin = winner && notes[zones.indexOf(winner)]
  return <div className="kit-editor">
    <div className="kit-stage">
      <div className="kit-overlay" data-draw={canEdit || undefined}>
        <canvas ref={canvasRef} aria-label="当前帧段预览" style={{ visibility: ready ? 'visible' : 'hidden' }}
          onPointerDown={e => {
            if (!ready || e.button || !e.isPrimary) return
            const winner = sample(e)
            if (mode === 'try' && winner) choose(zones.indexOf(winner))
            if (!canEdit) return
            start.current = { point: point(e), pointer: e.pointerId }
            e.currentTarget.setPointerCapture?.(e.pointerId)
          }} onPointerMove={e => {
            if (!ready) return
            sample(e)
            if (canEdit && start.current?.pointer === e.pointerId)
              draw(drag(mode, zone, start.current.point, point(e)))
          }} onPointerUp={e => {
            if (!canEdit || start.current?.pointer !== e.pointerId) return
            const b = drag(mode, zone, start.current.point, point(e))
            reset()
            if (b.width > 0 && b.height > 0) update(b)
          }} onPointerCancel={reset} onLostPointerCapture={reset} />
        {ready && head && outline(head, '#2051bd')}
        {ready && zones.map((z, i) => active(z) &&
          <span key={i}>{outline(i === index && draft || z,
            winner === z ? '#048551' : i === index ? '#ba481d' : '#8263b8', z.shape === 'ellipse')}</span>)}
        {recognition.candidates.map(c => <span key={c.partId}>{outline(c,
          recognition.picks.includes(c.partId) ? '#007571' : '#857c68', c.shape === 'ellipse', true)}</span>)}
      </div>
    </div>
    <div className="fs-row">
      {(['draw','move','resize','try'] as const).map(m => <button type="button" key={m}
        aria-pressed={mode === m} onClick={() => setMode(m)}>{modes[m]}</button>)}
    </div>
    <small>{mode === 'resize' ? '拖动右下角，左上角固定。' : mode === 'try' ? '点击选中命中项，仅本地试触，不播放反馈。' :
      mode === 'move' ? '在画面中拖动已选热区。' : '选择或新增热区后，在画面中拖出选区。'}
      {head && '蓝框是头部安全区。'}橙框是编辑项。优先级高者先命中，同级按列表顺序。</small>
    <output>当前命中 · {!probe ? '移入画面查看' : !probe.visible ? '透明点透' : !winner || !origin ? '普通分区' :
      [winner.id, partById(origin.partId ?? '', partOptions)?.name ?? origin.partId, sources[origin.source], '优先级 ' + winner.priority,
        winner.accepts.map(kind => uses[kind]).join('、')].filter(Boolean).join(' · ')}</output>
    {recognition.controls}
    <div className="fs-row">
      {zones.map((z, i) => <button key={i} type="button" aria-pressed={i === index}
        onClick={() => choose(i)}>{z.id || '未命名'} · {z.priority}{!active(z) && ' · 其他帧'}{notes[i]?.locked && ' · 已锁定'}</button>)}
      <button type="button" disabled={available <= 0} onClick={add}>新增热区</button>
    </div>
    {available <= 0 && <small className="fs-warning">全包最多 64 项，请合并或删减热区。</small>}
    {zone && note && <>
      {!active(zone) && <small>选中项不含当前帧。可调整帧段，或复制到当前帧后编辑。</small>}
      <ZoneFields zone={zone} note={note} frame={frame} first={first} last={last}
        partOptions={partOptions} reservedIds={reservedIds}
        problem={checkZone(zone, action, first, last, taken)} full={available <= 0}
        update={update} targets={targets} onCopy={onCopy} remove={() =>
          commit(zones.filter((_, i) => i !== index), notes.filter((_, i) => i !== index), 0)}
        duplicate={() => {
          const copy = duplicate(zone, note, action, used, single ? undefined : frame)
          commit([...zones, copy.zone], [...notes, copy.note], zones.length)
        }} />
    </>}
  </div>
}
