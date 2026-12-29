import { useLayoutEffect, useRef, useState, type MouseEvent } from 'react'
import { Fairy } from '../appearance/Fairy'
import { getFrame } from '../appearance/frame'
import type { Profile } from '../profiles/model'
import { abilityFor, contactPoint, type Ability } from './model'
import './anchorEditor.css'

interface Props {
  pet: Profile
  value: Ability
  change: (ability: Ability) => void
}

const fraction = (n: number) => n >= 0 && n <= 1
const percent = (n: number) => Math.round(n * 100) + '%'

function Preview({ pet, value, change }: Props) {
  const source = useRef<HTMLCanvasElement | null>(null)
  const marker = useRef<HTMLSpanElement>(null)
  const [zoom, setZoom] = useState(1)
  const [notice, setNotice] = useState('')
  const [state, setState] = useState({ ready: false, model: false, valid: false })

  // Read the live player once. Updating the dot on animation frames needs
  // neither another player nor a React render for every bone movement.
  function align(canvas: HTMLCanvasElement | null) {
    source.current = canvas
    const frame = canvas && getFrame(canvas)
    const point = frame && contactPoint(frame, value)
    const model = !!frame?.project
    const valid = !!point && fraction(point.x) && fraction(point.y)
    if (marker.current) {
      marker.current.hidden = !valid
      if (point && valid) {
        marker.current.style.left = point.x * 100 + '%'
        marker.current.style.top = point.y * 100 + '%'
      }
    }
    setState(old => old.ready === !!frame && old.valid === valid && old.model === model
      ? old : { ready: !!frame, model, valid })
  }
  // A still frame may never paint again after a settings edit.
  useLayoutEffect(() => align(source.current), [value.x, value.y, value.mirror, value.node])

  function pick(event: MouseEvent<HTMLButtonElement>) {
    const canvas = source.current
    const frame = canvas && getFrame(canvas)
    if (!canvas || !frame || frame.project || value.node) return
    const bounds = canvas.getBoundingClientRect()
    const r = frame.rect
    const u = ((event.clientX - bounds.left) / bounds.width - r.x) / r.width
    const v = ((event.clientY - bounds.top) / bounds.height - r.y) / r.height
    if (!event.detail) change({ ...value, x: .5, y: .5 })
    else if (fraction(u) && fraction(v)) change({ ...value, x: value.mirror ? 1 - u : u, y: v })
  }

  const hint = !state.ready ? '等待待机画面…'
    : state.model && !value.node ? '请填写模型中的接点节点名。'
    : !state.model && value.node ? '当前是二维画面。清空节点名后可标注二维接点。'
    : !state.valid ? (state.model ? '找不到可见节点，请核对名称和取景。' : '当前画面没有有效接点。')
    : state.model ? '标记跟随当前节点。换装后请重新检查。'
    : '点击画面设点，回车居中。横向从左向右，纵向从上向下。'

  return <div className="anchor-view">
    <button type="button" className="anchor-art" aria-label={pet.name + '的待机接点预览'}
      style={{ width: 160 * zoom }} disabled={!state.ready || state.model || !!value.node} onClick={pick}>
      <span ref={marker} className="anchor-dot" aria-hidden="true" hidden />
      <Fairy target="social-anchor" purpose="preview" instanceId={pet.id} revision={pet.revision}
        appearance={pet.appearance} packId={pet.packId} modelSettings={pet.modelSettings ?? undefined}
        pose="idle" size={160} onPaint={align} onInvalidate={() => align(null)} onNotice={setNotice} />
    </button>
    <label>预览缩放
      <select value={zoom} onChange={event => setZoom(Number(event.target.value))}>
        {[.75, 1, 1.25].map(scale => <option key={scale} value={scale}>{percent(scale)}</option>)}
      </select>
    </label>
    <p role="status">{notice || hint}</p>
  </div>
}

export function AnchorEditor({ pet, value, change }: Props) {
  const initial = abilityFor(pet)
  const stale = value.look !== initial.look
  const draft = stale ? initial : value
  const patch = (next: Partial<Ability>) => change({ ...draft, ...next })
  const roles = [draft.flies && draft.capacity > 0 && '携带伙伴', draft.mass > 0 && '搭乘'].filter(Boolean)
  return <section className="anchor-editor" aria-label="形象能力与接点">
    <Preview key={pet.id + '/' + initial.look + '/' + pet.revision} pet={pet} value={draft} change={change} />
    <div className="anchor-fields">
      <label><input type="checkbox" checked={draft.flies} onChange={e => patch({ flies: e.target.checked })} />会飞</label>
      <div className="anchor-roles">
        {(['capacity', 'mass'] as const).map(key => <label key={key}>{key === 'capacity' ? '承重等级' : '搭乘重量'}
          <select value={draft[key]} onChange={event => patch({ [key]: Number(event.target.value) })}>
            <option value={0}>{key === 'capacity' ? '不携带' : '不搭乘'}</option>
            {['轻', '中', '重'].map((label, i) => <option key={label} value={i + 1}>{i + 1} · {label}</option>)}
          </select>
        </label>)}
      </div>
      <p>{roles.length ? '可' + roles.join('、') + '，还需双方允许且路线安全。' : '尚无搭乘角色，仍可参加原地互动。'}
        {draft.capacity > 0 && !draft.flies && '携带伙伴还需勾选“会飞”。'}</p>
      {(['x', 'y'] as const).map(key => {
        const label = key === 'x' ? '二维横向' : '二维纵向'
        return <label className="anchor-axis" key={key}>{label}
          <input aria-label={label} type="range" min={0} max={1} step={.01} value={draft[key]}
            aria-valuetext={percent(draft[key])} onChange={e => patch({ [key]: e.target.valueAsNumber })} />
          <span>{percent(draft[key])}</span>
        </label>
      })}
      <label><input type="checkbox" checked={draft.mirror} onChange={e => patch({ mirror: e.target.checked })} />水平镜像二维接点</label>
      <label>三维节点名<input type="text" maxLength={96} placeholder="使用二维接点时留空" value={draft.node}
        onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) e.preventDefault() }}
        onChange={e => patch({ node: e.target.value.replace(/[\u0000-\u001f\u007f-\u009f]/g, '') })} /></label>
      {stale && <p role="alert">形象已切换，原接点失效，请重新标注。</p>}
    </div>
  </section>
}
