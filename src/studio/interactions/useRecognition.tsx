import { useLayoutEffect, useState, type RefObject } from 'react'
import { recognizeParts, type PartCandidate, type Recognition, type Template } from './recognition'
import { partById } from './parts'

interface Props {
  canvasRef: RefObject<HTMLCanvasElement | null>
  action: string
  frame: number
  ready: boolean
  mirrored?: boolean
  available: number
  existing: Set<string>
  accept: (candidates: PartCandidate[]) => void
}

function read(canvas: HTMLCanvasElement) {
  // Installed artwork can be much larger than the studio's preview.
  if (Math.max(canvas.width, canvas.height) > 480) {
    const small = document.createElement('canvas')
    const scale = 240 / Math.max(canvas.width, canvas.height)
    small.width = Math.max(1, Math.round(canvas.width * scale))
    small.height = Math.max(1, Math.round(canvas.height * scale))
    const context = small.getContext('2d')
    if (!context) return
    context.drawImage(canvas, 0, 0, small.width, small.height)
    return context.getImageData(0, 0, small.width, small.height)
  }
  return canvas.getContext('2d')?.getImageData(0, 0, canvas.width, canvas.height)
}

const name = (id: string) => partById(id)?.name ?? id

export function useRecognition({ canvasRef, action, frame, ready, mirrored = false, existing, available, accept }: Props) {
  const [template, setTemplate] = useState<Template>('chibi')
  const [flip, setFlip] = useState(mirrored)
  const [review, show] = useState<Recognition>()
  const [picks, select] = useState<string[]>([])
  const clear = () => show(undefined)
  useLayoutEffect(clear, [action, frame, ready, template, flip])
  useLayoutEffect(() => setFlip(mirrored), [mirrored, action])
  function scan() {
    try {
      const pixels = canvasRef.current && read(canvasRef.current)
      if (pixels) {
        const result = recognizeParts(pixels, template, flip)
        show(result)
        select(result.candidates.filter(c => c.confidence === 'likely' && !existing.has(c.partId)).map(c => c.partId))
        return
      }
    } catch { /* A tainted canvas must not be sent to another decoder. */ }
    show({ candidates: [], warnings: ['读取画面失败，请检查图片或改为手动标定。'], missing: [] })
  }
  const candidates = review?.candidates.filter(c => !existing.has(c.partId)) ?? []
  const covered = review?.candidates.filter(c => existing.has(c.partId)) ?? []
  const missing = review?.missing.filter(id => !existing.has(id)) ?? []
  const checked = candidates.filter(c => picks.includes(c.partId))
  const animal = template === 'quadruped'
  const controls = <div className="kit-scan">
    <div className="kit-fields">
      <label>离线模板<select value={template} onChange={e => setTemplate(e.target.value as Template)}>
        <option value="chibi">Q 版人形</option><option value="human">普通人形</option><option value="quadruped">四足动物</option>
      </select></label>
      <label>画面朝向<select value={Number(flip)} onChange={e => setFlip(!!+e.target.value)}>
        <option value={0}>{animal ? '头朝左' : '角色左手在画面右侧'}</option>
        <option value={1}>{animal ? '头朝右' : '角色左手在画面左侧'}</option>
      </select></label>
      <button type="button" disabled={!ready} onClick={scan}>识别当前帧</button>
    </div>
    <small>只分析本帧透明轮廓，不联网。虚线为候选，确认前不生效。</small>
    {review && <>
      {review.warnings.map(text => <small key={text} className="fs-warning">{text}</small>)}
      {covered.length > 0 && <small>已有标定，保留原样 · {covered.map(c => name(c.partId)).join('、')}</small>}
      {missing.length > 0 && <small>未识别，可手动补充 · {missing.map(name).join('、')}</small>}
      {candidates.length > 0 && <>
        <div className="kit-suggestions">
          {candidates.map(c => <label key={c.partId}>
            <input type="checkbox" checked={picks.includes(c.partId)} onChange={e => select(e.target.checked ?
              [...picks, c.partId] : picks.filter(id => id !== c.partId))} />
            {name(c.partId)} · {c.confidence === 'likely' ? '较可靠' : '待确认'}
            <small>{c.reason}</small>
          </label>)}
        </div>
        <small>仅添加所选项，默认允许触摸。未选项将丢弃，已有热区优先。</small>
        {checked.length > available && <small className="fs-warning">全包最多 64 项，还可添加 {Math.max(0, available)} 项。请减少勾选或合并热区。</small>}
      </>}
      <div className="fs-row">
        {candidates.length > 0 && <>
          <button type="button" onClick={() => select(checked.length === candidates.length ? [] : candidates.map(c => c.partId))}>
            {checked.length === candidates.length ? '取消全选' : '全选候选'}</button>
          <button type="button" disabled={!checked.length || checked.length > available || !ready}
            onClick={() => accept(checked)}>确认所选（{checked.length}）</button>
        </>}
        <button type="button" onClick={clear}>{candidates.length ? '拒绝本次候选' : '关闭识别结果'}</button>
      </div>
    </>}
  </div>
  return { controls, candidates, picks, clear }
}
