import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { clipLabel } from '../../appearance/ClipAudition'
import { frameSample, loading, released, resourceSnapshot } from '../../appearance/diagnostics'
import { hitThreshold } from '../../appearance/frame'
import type { ModelInfo, ModelTake } from '../../appearance/model3d'
import type { SpatialGuide, SpatialPick, SpatialScene, SpatialZone } from '../../appearance/spatial'
import type { Scene } from '../../appearance/three'
import { partName } from './ZoneFields'
import { angles, directions, drawPose, edge, useSpatialVision, views,
  type SpatialCapture, type SpatialHint, type VisionOptions } from './vision'

const duration = (model: ModelInfo, clip: number | null) => clip === null ? 0
  : Math.max(0, Math.round((model.animations[clip]?.duration ?? 0) * 1000))

export interface PreviewOptions extends VisionOptions {
  packId: string
  revision?: string
  model: ModelInfo
  disabled?: boolean
  onCapture?: (capture: SpatialCapture) => void
  onPoseChange?: (clip: number | null, elapsedMs: number) => void
  hints?: readonly SpatialHint[]
}

interface Props extends PreviewOptions {
  scene: Scene
  picker: SpatialScene
  draft: string
  focus?: SpatialZone
  zones: readonly SpatialZone[]
  allowPoint: boolean
  onTrial: (result?: SpatialPick) => void
  onPoint: (result?: SpatialPick) => void
  fail: (reason: string) => void
}

function Guide({ guide, hints }: { guide: SpatialGuide; hints: readonly SpatialHint[] }) {
  const overlay = useRef<HTMLCanvasElement>(null)
  useLayoutEffect(() => {
    const ctx = overlay.current?.getContext('2d')
    if (!ctx) return
    ctx.clearRect(0, 0, edge, edge)
    ctx.lineWidth = 2.5
    ctx.strokeStyle = '#246c9c'
    ctx.fillStyle = '#e8fcff'
    ctx.beginPath()
    for (const { point, parent } of guide.joints) {
      if (parent) {
        ctx.moveTo(parent.x * edge, parent.y * edge)
        ctx.lineTo(point.x * edge, point.y * edge)
      }
      ctx.moveTo(point.x * edge + 4, point.y * edge)
      ctx.arc(point.x * edge, point.y * edge, 4, 0, Math.PI * 2)
    }
    ctx.fill()
    ctx.stroke()
    ctx.strokeStyle = '#8948bd'
    ctx.fillStyle = '#8948bd1c'
    ctx.setLineDash([9, 6])
    for (const { shape, x, y, width, height } of hints) {
      if (!(width > 0 && height > 0 && x >= 0 && y >= 0 && x + width <= 1 && y + height <= 1)) continue
      ctx.beginPath()
      if (shape === 'rect') ctx.rect(x * edge, y * edge, width * edge, height * edge)
      else ctx.ellipse((x + width / 2) * edge, (y + height / 2) * edge, width * edge / 2, height * edge / 2,
        0, 0, Math.PI * 2)
      ctx.fill()
      ctx.stroke()
    }
    ctx.setLineDash([])
    ctx.strokeStyle = '#c54b04'
    ctx.fillStyle = 'white'
    for (const path of guide.outlines) {
      ctx.beginPath()
      path.forEach(({ x, y }, i) => i ? ctx.lineTo(x * edge, y * edge) : ctx.moveTo(x * edge, y * edge))
      ctx.stroke()
    }
    if (guide.center) {
      ctx.beginPath()
      ctx.arc(guide.center.x * edge, guide.center.y * edge, 6, 0, Math.PI * 2)
      ctx.fill()
      ctx.stroke()
    }
  }, [guide, hints])
  return <canvas ref={overlay} width={edge} height={edge} aria-hidden="true" />
}

export function Preview({ packId, model, revision, scene, picker, focus, zones, allowPoint, disabled,
  onTrial, onPoint, onCapture, onPoseChange, hints = [], fail, draft,
  onVisionChange, visionOwner, visionRevision }: Props) {
  const output = useRef<HTMLCanvasElement>(null)
  const [yaw, setYaw] = useState(0)
  const [skeleton, setSkeleton] = useState(false)
  const [clip, setClip] = useState<number | null>(null)
  const [elapsedMs, seek] = useState(0)
  const [playing, play] = useState(false)
  const [placing, place] = useState(false)
  const [captureError, setCaptureError] = useState('')
  const [selectedHint, selectHint] = useState<SpatialHint>()
  const [guide, setGuide] = useState<SpatialGuide>({ joints: [], outlines: [] })
  const take = useMemo<ModelTake>(() => ({
    action: 'core:idle', revision: revision ?? '',
    clip: clip === null ? undefined : { index: clip, weight: 1, cut: { mode: 'hold', markers: [] } },
  }), [clip, revision])
  const max = duration(model, clip)
  const view = directions.find(d => angles[d] === yaw || (d === 'back' && yaw === -180))
  const pointMode = placing && allowPoint && !disabled
  useEffect(() => { if (!allowPoint || disabled) place(false) }, [allowPoint, disabled])

  useLayoutEffect(() => {
    const canvas = output.current!
    loading(canvas)
    return () => released(canvas)
  }, [])
  useLayoutEffect(() => {
    try {
      const canvas = output.current!
      const ctx = canvas.getContext('2d', { willReadFrequently: true })
      if (!ctx) throw Error()
      ctx.clearRect(0, 0, edge, edge)
      ctx.drawImage(drawPose({ scene, packId, take, elapsedMs }, yaw), 0, 0, edge, edge)
      resourceSnapshot(canvas, { ...scene.stats(), clocks: +playing, animations: +playing })
      frameSample(canvas, true)
    } catch {
      fail('三维预览暂时无法绘制，请重试。')
    }
  }, [scene, packId, take, yaw, elapsedMs, playing, fail])
  useLayoutEffect(() => {
    setGuide(picker.guide(focus?.target ?? '', focus?.volume, skeleton))
  }, [picker, focus?.target, focus?.volume, skeleton, take, yaw, elapsedMs])
  useEffect(() => {
    if (!playing) return
    const pause = () => { if (document.hidden) play(false) }
    if (document.hidden || disabled || elapsedMs >= max) { play(false); return }
    document.addEventListener('visibilitychange', pause)
    const timer = window.setTimeout(() => seek(Math.min(max, elapsedMs + 83)), 83)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', pause)
    }
  }, [playing, disabled, elapsedMs, max])

  const { projections, clear } = useSpatialVision({ scene, packId, take, elapsedMs, clip, yaw, draft, fail,
    enabled: !playing && !disabled, onVisionChange, visionOwner, visionRevision })
  const allHints = [...hints, ...projections]
  const shown = allHints.filter(h => h.view === view && h.clip === clip && h.elapsedMs === elapsedMs)
  const isolated = selectedHint && shown.includes(selectedHint) ? selectedHint : undefined
  useEffect(() => {
    if (selectedHint && !hints.includes(selectedHint) && !projections.includes(selectedHint)) selectHint(undefined)
  }, [selectedHint, hints, projections])

  function setPose(index: number | null, time: number) {
    play(false)
    setClip(index)
    seek(time)
    onPoseChange?.(index, time)
  }
  function capture() {
    if (!view || playing || !output.current || !onCapture || disabled) return
    setCaptureError('')
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = edge
    try {
      const ctx = canvas.getContext('2d')
      if (!ctx) throw Error()
      // The guide, checkerboard and hints are all separate DOM layers.
      ctx.drawImage(output.current, 0, 0)
    } catch {
      setCaptureError('无法复制当前视图，请重新取景。')
      return
    }
    onCapture({ canvas, view, clip, elapsedMs })
  }
  function sample(u: number, v: number) {
    const ctx = output.current?.getContext('2d')
    if (!ctx || !(u >= 0 && u < 1 && v >= 0 && v < 1)) return
    const alpha = ctx.getImageData(Math.floor(u * edge), Math.floor(v * edge), 1, 1).data[3]!
    if (alpha >= hitThreshold) return picker.pick(u, v, zones)
  }

  return <div className="spatial-view">
    <button type="button" className="spatial-stage" aria-label={pointMode ? '点选模型表面添加球体' : '试触三维模型'}
      onClick={event => {
        const rect = output.current!.getBoundingClientRect()
        const centered = !event.detail && !event.clientX && !event.clientY
        const u = centered ? .5 : (event.clientX - rect.left) / rect.width
        const v = centered ? .5 : (event.clientY - rect.top) / rect.height
        if (playing) setPose(clip, elapsedMs)
        const hit = sample(u, v)
        if (pointMode) {
          onPoint(hit)
          if (hit) place(false)
        } else onTrial(hit)
      }}>
      <canvas ref={output} width={edge} height={edge} />
      <Guide guide={guide} hints={isolated ? [isolated] : shown} />
    </button>
    <div className="spatial-row">
      <button type="button" aria-pressed={!pointMode} onClick={() => place(false)}>试触</button>
      <button type="button" aria-pressed={pointMode} disabled={!allowPoint || disabled} onClick={() => place(true)}>点选加球</button>
      <label><input type="checkbox" checked={skeleton} onChange={e => setSkeleton(e.target.checked)} />显示骨架</label>
    </div>
    <div className="spatial-row">
      {directions.map(key => <button type="button" key={key} aria-pressed={view === key}
        onClick={() => setYaw(angles[key])}>{views[key]}</button>)}
    </div>
    <label className="spatial-row">旋转 {yaw}°
      <input aria-label="旋转视角" type="range" min="-180" max="180" value={yaw}
        onChange={e => setYaw(e.target.valueAsNumber)} />
    </label>
    {!!model.animations.length && <>
      <label>检查姿势<select aria-label="检查姿势" value={clip ?? ''} onChange={e => {
        setPose(e.target.value === '' ? null : Number(e.target.value), 0)
      }}>
        <option value="">静止姿势</option>
        {model.animations.map((_, i) => <option key={i} value={i} disabled={!duration(model, i)}>
          {clipLabel(model, i)}</option>)}
      </select></label>
      {clip !== null && <div className="spatial-row">
        <button type="button" disabled={disabled} onClick={() => {
          const next = !playing && elapsedMs >= max ? 0 : elapsedMs
          seek(next)
          play(!playing)
          onPoseChange?.(clip, next)
        }}>{playing ? '暂停' : '播放'}</button>
        <input type="range" aria-label="动画进度（毫秒）" min="0" max={max} value={elapsedMs}
          onChange={e => setPose(clip, e.target.valueAsNumber)} />
        <small>{elapsedMs} ms</small>
      </div>}
    </>}
    {onCapture && <button type="button" disabled={!view || playing || disabled} onClick={capture}>
      {playing ? '暂停后截取' : !view ? '选择正侧背面后截取' : '截取' + views[view] + '干净视图'}
    </button>}
    {captureError && <p role="alert">{captureError}</p>}
    {!!allHints.length && <details className="spatial-hints" open={!!projections.length}>
      <summary>核对视角候选 · {allHints.length}</summary>
      <small>点选可单独查看，再点一次显示同视角全部候选。紫色虚线仅供对照，请手动选择三维节点或体积。</small>
      <div className="spatial-row spatial-candidates">
        {allHints.map((hint, i) => <button key={i} type="button" aria-pressed={isolated === hint}
          disabled={!directions.includes(hint.view) || (hint.clip !== null && !model.animations[hint.clip])
            || hint.elapsedMs < 0 || hint.elapsedMs > duration(model, hint.clip)}
          onClick={() => {
            selectHint(isolated === hint ? undefined : hint)
            setYaw(angles[hint.view])
            if (playing || hint.clip !== clip || hint.elapsedMs !== elapsedMs) setPose(hint.clip, hint.elapsedMs)
          }}>
          {partName(hint.partId)} · {views[hint.view]} · {hint.elapsedMs} ms
          {hint.uncertain && <small> · 不确定</small>}
          {hint.note && <small> · 建议 {hint.note}</small>}
        </button>)}
      </div>
      {!!projections.length && <button type="button" onClick={clear}>清除临时投影</button>}
    </details>}
  </div>
}
