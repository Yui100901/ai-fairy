import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { openFrames, preview, type DrawFrame } from './paint'
import { layout } from './sequence'
import { issue, type Art, type Head, type Slot } from './kit'
import { FrameEditor } from './FrameEditor'
import type { CopyTargets } from './ZoneFields'

export { box } from './FrameEditor'

interface Props extends CopyTargets {
  item: Art
  slot: Slot
  head?: Head
  visible: boolean
  change: (value: Art) => void
  reserved: string[]
}

export function Zones({ item, slot, head, visible, change, reserved, targets, onCopy }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const [open, edit] = useState(false)
  const [cursor, seek] = useState(0)
  const [message, show] = useState('')
  const [decoder, prepare] = useState<{ source: Art; draw: DrawFrame }>()
  // Updating a box does not reopen the image. A sheet is decoded once and
  // paused on the selected playback frame, including repeated source cells.
  const { picture, grid, mirror } = item
  const source = useMemo(() => ({ picture, grid, mirror }), [picture, grid, mirror])
  const sheet = issue(slot, source) ? undefined : layout(source)
  const first = sheet?.first ?? 0, last = sheet?.last ?? 0
  const frame = Math.max(first, Math.min(cursor, last))
  const active = visible && !!sheet
  const draw = open && active && decoder?.source === source ? decoder.draw : undefined
  const safety = open ? undefined : head
  useLayoutEffect(() => {
    show('')
    prepare(undefined)
    if (canvas.current && active) {
      if (open) return openFrames(canvas.current, source, show, draw => prepare({ source, draw }))
      return preview(canvas.current, source, show, safety)
    }
  }, [source, active, open, safety])
  useLayoutEffect(() => { draw?.(frame) }, [draw, frame])
  const zones = item.hotspots ?? []
  return <>
    {sheet && <>
      <small>{sheet.originals} 张原画 · 播放 {last - first + 1} 帧 · {sheet.ms ? sheet.ms + ' 毫秒' : '静图'} ·
        展开约 {(sheet.bytes / 1048576).toFixed(2)} MiB · {slot.exit}</small>
      {!open && <div className="kit-stage"><canvas ref={canvas} aria-label="当前帧段预览" /></div>}
    </>}
    {message && <p role="alert">{message}</p>}
    <label className="fs-check"><input type="checkbox" checked={open} onChange={e => edit(e.target.checked)} />逐帧标定局部热区（{zones.length}）</label>
    {open && <>
      {grid && sheet && <div className="fs-row">
        <button type="button" disabled={frame <= first} onClick={() => seek(frame - 1)}>前一帧</button>
        <label>播放帧 {frame} · 原画 {sheet.frames?.[frame] ?? frame}
          <input type="range" min={first} max={last} disabled={first === last} value={frame} onChange={e => seek(+e.target.value)} />
        </label>
        <button type="button" disabled={frame >= last} onClick={() => seek(frame + 1)}>后一帧</button>
        {sheet.frames && <label>跳到原画的首次播放<select value=""
          onChange={e => seek(sheet.frames!.indexOf(+e.target.value))}>
          <option value="" disabled>选择原画</option>
          {[...new Set(sheet.frames)].map(n => <option key={n} value={n}>原画 {n}</option>)}
        </select></label>}
      </div>}
      <FrameEditor canvasRef={canvas} ready={!!draw && active} action={slot.id} frame={frame}
        first={first} last={last} frameScoped={!!grid} mirrored={mirror} head={head} zones={zones} reserved={reserved}
        notes={item.zoneNotes} targets={targets} onCopy={onCopy}
        onChange={(hotspots, zoneNotes) => change({ ...item, hotspots, zoneNotes })} />
    </>}
  </>
}
