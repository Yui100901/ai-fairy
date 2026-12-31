import { useState } from 'react'
import { actionNames } from '../../appearance/actions'
import type { Draft, Pose, VisionCandidate } from './client'
import { describe, pngUrl, samePose } from './frames'

const dimensions = { x: '左', y: '上', width: '宽', height: '高' }
const problems: Record<Draft['problems'][number], string> = {
  invalidFrame: '画面编号不符', invalidNode: '投影不能指定骨骼节点', duplicate: '同一画面重复部位',
  bounds: '坐标越界或不足一像素', invalidShape: '形状不支持', invalidConfidence: '置信度越界',
  unknownPart: '未知部位', unknownAction: '动作不在本地允许范围内', unknownEmotion: '未知情绪',
  unsafeLine: '建议为空或短句不符合要求',
}
const emotions = { joy: '喜悦', surprise: '惊讶', curiosity: '好奇', affection: '亲近', embarrassment: '害羞' }

interface Edit {
  item: VisionCandidate
  state: 'review' | 'accepted' | 'rejected'
  includeSuggestion: boolean
}

function fresh(item: VisionCandidate): Edit {
  return { item, state: 'review', includeSuggestion: false }
}

function valid({ x, y, width, height }: VisionCandidate) {
  return x >= 0 && y >= 0 && width >= 1 / 256 && height >= 1 / 256 && x + width <= 1 && y + height <= 1
}

function outline({ shape, x, y, width, height }: VisionCandidate, original = false) {
  return <span aria-hidden="true" className={original ? 'pv-original' : 'pv-current'} style={{
    left: x * 100 + '%', top: y * 100 + '%', width: width * 100 + '%', height: height * 100 + '%',
    borderRadius: shape === 'rect' ? 0 : '50%',
  }} />
}

function Item({ label, edit, image, original, update }: {
  label: string
  edit: Edit
  image: string
  original: VisionCandidate
  update: (edit: Edit) => void
}) {
  const { item, includeSuggestion, state } = edit
  const { suggestion } = item
  const patch = (change: Partial<VisionCandidate>) => update({ ...edit, item: { ...item, ...change } })
  const coordinates = Object.keys(dimensions) as (keyof typeof dimensions)[]
  return <fieldset>
    <legend>{label} · {describe(item)}</legend>
    {state === 'rejected' ? <button type="button" onClick={() => update({ ...edit, state: 'review' })}>撤销拒绝</button> : <>
      <div className="pv-options">
        <div className="pv-image">
          <img src={pngUrl(image)} alt={label + '范围对比'} />
          {outline(original, true)}
          {valid(item) && outline(item)}
        </div>
        <div className="pv-edit">
          <label>形状 <select value={item.shape} onChange={e => patch({ shape: e.target.value === 'rect' ? 'rect' : 'ellipse' })}>
            <option value="ellipse">椭圆</option>
            <option value="rect">矩形</option>
          </select></label>
          {coordinates.map(d => <label key={d}>{dimensions[d]} %
            <input type="number" min="0" max="100" step="any"
              value={Number.isFinite(item[d]) ? +(item[d] * 100).toFixed(4) : ''}
              onChange={e => patch({ [d]: e.target.valueAsNumber / 100 })} />
          </label>)}
        </div>
      </div>
      <p>{item.uncertain ? '不确定，请手动核对。' : ''}模型置信度 {Math.round(item.confidence * 100)}%</p>
      {!valid(item) && <p role="alert">请将范围留在图内，宽高均至少为一像素。</p>}
      {suggestion && <label><input type="checkbox" checked={includeSuggestion}
        onChange={e => update({ ...edit, includeSuggestion: e.target.checked })} />
        {item.view === 'flat' ? '一并保留建议，稍后复核' : '仅在投影旁显示建议，不加入规则'} · {
          [suggestion.action && actionNames[suggestion.action], suggestion.emotion && emotions[suggestion.emotion],
          suggestion.line && '「' + suggestion.line + '」'].filter(Boolean).join(' · ')}
      </label>}
      <div className="pv-options">
        <label><input type="checkbox" checked={state === 'accepted'}
          onChange={e => update({ ...edit, state: e.target.checked ? 'accepted' : 'review' })} />
          {item.view === 'flat' ? '采纳此项' : '保留投影供核验'}
        </label>
        <button type="button" onClick={() => update({ ...edit, state: 'rejected' })}>拒绝</button>
        <button type="button" onClick={() => update(fresh(original))}>还原候选</button>
      </div>
    </>}
  </fieldset>
}

export function Compare({ frames, images, draft, reset, onApply, partName }: {
  frames: Pose[]
  images: string[]
  draft: Draft
  reset: () => void
  partName?: (id: string) => string | undefined
  onApply: (candidates: VisionCandidate[]) => void
}) {
  const [edits, setEdits] = useState(() => draft.candidates.map(fresh))
  const picked = edits.filter(e => e.state === 'accepted')
  const missing = frames.filter(frame => !edits.some(e => samePose(e.item, frame)))
  const spatial = frames.some(f => f.view !== 'flat')
  function apply() {
    const values = picked.map(({ item, includeSuggestion }) => {
      const copy = { ...item }
      if (!includeSuggestion) delete copy.suggestion
      return copy
    })
    onApply(values)
    reset()
  }
  return <>
    <p>本轮得到 {edits.length} 项候选。橙色虚线为原始建议，绿色实线为当前范围。左右以角色自身为准。</p>
    {spatial && <p>这些画面仅用于核对投影。请转动模型检查遮挡和空间位置，手动确认骨骼绑定。</p>}
    {missing.length > 0 && <p role="status">{missing.map(describe).join('、')} 未返回有效候选，可手动补标。</p>}
    {(draft.discarded > 0 || draft.unsafeSuggestions > 0) && <p role="status">
      已忽略 {draft.discarded} 项无效或重名区域、{draft.unsafeSuggestions} 项无效建议。
      {draft.problems.map(reason => problems[reason]).join('、')}。
    </p>}
    {edits.map((edit, i) => <Item key={i} label={partName?.(edit.item.partId) || edit.item.partId}
      edit={edit} image={images[frames.findIndex(frame => samePose(edit.item, frame))]!}
      original={draft.candidates[i]!} update={next => setEdits(edits.map((e, index) => index === i ? next : e))} />)}
    <div className="pv-options">
      <button type="button" disabled={!picked.length || picked.some(e => !valid(e.item))} onClick={apply}>
        {spatial ? '带到三维核验' : '加入编辑草稿'}（{picked.length}）
      </button>
      <button type="button" onClick={reset}>丢弃本轮</button>
    </div>
  </>
}
