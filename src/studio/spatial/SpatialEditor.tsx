import { useEffect, useRef, useState } from 'react'
import { loadModel } from '../../appearance/modelPlayer'
import type { SpatialPick, SpatialScene, SpatialZone } from '../../appearance/spatial'
import type { Scene } from '../../appearance/three'
import { Preview, type PreviewOptions } from './Preview'
import { bindingError, newVolume, partName, ZoneFields } from './ZoneFields'
import './spatial.css'

export type { SpatialCapture, SpatialHint, SpatialView, SpatialVision } from './vision'

export interface SpatialEditorProps extends PreviewOptions {
  zones: readonly SpatialZone[]
  // Native validation shares one ID namespace with the pack's 2D hotspots.
  reservedIds?: readonly string[]
  partOptions?: readonly import('../interactions/parts').Part[]
  onChange: (updated: SpatialZone[]) => void
  annotations?: {
    locks: ReadonlySet<string>
    lock: (id: string, enabled: boolean) => void
    commit: (zones: SpatialZone[], id: string, source: 'offline' | 'manual') => void
  }
  onHit?: (zone?: SpatialZone) => void
  onPendingChange?: (pending: boolean) => void
}

interface Session {
  scene: Scene
  picker: SpatialScene
  fail: (message: string) => void
}

interface Draft {
  source: '编辑' | '离线候选' | '手工' | '点选'
  zone: SpatialZone
  original: string
}

function nextId(zones: readonly SpatialZone[], reserved: readonly string[] = []) {
  const existing = new Set([...reserved, ...zones.map(z => z.id)])
  let i = 1
  while (existing.has('spatial-' + i)) i++
  return 'spatial-' + i
}

const reasons = { volume: '局部体积', skin: '蒙皮权重', surface: '可见表面' }

function Bindings(props: SpatialEditorProps & Session) {
  const { zones, picker, disabled, onChange, onHit } = props
  const [selected, choose] = useState('')
  const [sessionLocks, lock] = useState<Set<string>>(new Set())
  const locked = props.annotations?.locks ?? sessionLocks
  const [review, setReview] = useState<SpatialZone[]>()
  const [draft, edit] = useState<Draft>()
  const [notice, tell] = useState('')
  const original = JSON.stringify([zones, props.reservedIds])
  const pending = draft?.original === original ? draft : undefined
  const hasPending = !!pending
  const report = useRef(props.onPendingChange)
  useEffect(() => { report.current = props.onPendingChange })
  useEffect(() => { report.current?.(hasPending) }, [hasPending])
  useEffect(() => () => report.current?.(false), [])
  useEffect(() => {
    if (draft && draft.original !== original) {
      edit(undefined)
      tell('外层草稿已更新，请重新核对绑定。')
    }
  }, [draft, original])
  const current = zones.find(z => z.id === selected) ?? zones[0]
  const focus = pending?.zone ?? current
  const canAdd = !disabled && !pending && zones.length < 64
  const isLocked = !!focus && (!pending || pending.source === '编辑') && locked.has(focus.id)
  const error = focus && bindingError(focus, picker)
  const proposed = !pending ? zones : pending.source === '编辑'
    ? zones.map(z => z.id === pending.zone.id ? pending.zone : z) : [...zones, pending.zone]
  const unbound = zones.filter(z => !!bindingError(z, picker))
  const candidates = review?.filter(candidate => !zones.some(zone =>
    picker.resolve(zone.target)?.target === candidate.target && !zone.volume))

  function add(source: Draft['source'], zone: SpatialZone) {
    if (!canAdd) return
    edit({ source, zone: { ...zone, id: nextId(zones, props.reservedIds) }, original })
    tell('正在预览' + source + '绑定。确认后加入草稿。')
  }
  function manual(hit?: SpatialPick) {
    const target = hit?.target ?? 'root'
    add(hit ? '点选' : '手工', {
      id: '', partId: 'body', base: 'body', target, volume: newVolume(picker, target, hit?.local),
      priority: 75, accepts: ['touch'],
    })
  }
  function trial(hit?: SpatialPick) {
    const zone = hit?.zone
    if (!hit) tell('这里没有可见表面，请点在模型上。')
    else if (!zone) tell('触到 ' + hit.target + '，此处还没有绑定。')
    else {
      if (!pending) choose(zone.id)
      tell('命中 ' + partName(zone.partId) + ' · ' + reasons[hit.via] + ' · ' + zone.target
        + ' · 优先级 ' + zone.priority + (zone.accepts.includes('touch') ? '' : ' · 未允许触摸'))
    }
    onHit?.(zone)
  }
  function commit() {
    if (disabled || !pending || error || isLocked || proposed.length > 64) return
    choose(pending.zone.id)
    if (props.annotations) props.annotations.commit([...proposed], pending.zone.id,
      pending.source === '离线候选' ? 'offline' : 'manual')
    else onChange([...proposed])
    edit(undefined)
    tell('已更新草稿，可继续试触或调整。')
  }

  return <section className="spatial-editor" aria-label="三维部位标定">
    <Preview {...props} draft={original} focus={error ? undefined : focus} zones={error ? zones : proposed} allowPoint={canAdd}
      onTrial={trial} onPoint={hit => hit ? manual(hit) : tell('没有选中可见表面，请点在模型上。')} />
    <div className="spatial-controls">
      <div role="status" className="spatial-status">{notice || '点击模型试触，橙色轮廓表示当前体积。左右以角色自身为准。'}</div>
      <div className="spatial-row">
        <strong>三维绑定 · {zones.length}/64</strong>
        <button type="button" disabled={!canAdd} onClick={() => manual()}>手工新增</button>
        <button type="button" disabled={!canAdd} onClick={() => setReview(picker.suggest())}>离线识别</button>
      </div>
      {!!unbound.length && <p role="alert">未绑定或参数失效 · {unbound.map(z => z.id).join('、')}</p>}
      {zones.length >= 64 && <p>已达 64 条上限，请合并或删除后再添加。</p>}
      {!!zones.length && <label>当前绑定
        <select aria-label="当前绑定" disabled={!!pending} value={current?.id}
          onChange={e => { choose(e.target.value); tell('') }}>
          {zones.map(z => <option key={z.id} value={z.id}>
            {locked.has(z.id) ? '已锁定 · ' : ''}{unbound.includes(z) ? '未绑定 · ' : ''}
            {partName(z.partId)} · {z.target} · {z.id}
          </option>)}
        </select>
      </label>}
      {review && <div className="spatial-review">
        <div className="spatial-row">
          <strong>待确认 · {candidates?.length}</strong>
          <button type="button" onClick={() => setReview(undefined)}>收起候选</button>
        </div>
        {candidates?.length ? <div className="spatial-candidates">
          {candidates.map(z => <div key={z.id} className="spatial-row">
            <button type="button" disabled={!canAdd} onClick={() => add('离线候选', z)}>
              核对 {partName(z.partId)} · {z.target}
            </button>
            <button type="button" disabled={!!pending} aria-label={'忽略 ' + z.target}
              onClick={() => setReview(review.filter(item => item.id !== z.id))}>忽略</button>
          </div>)}
        </div> : <p>没有新增候选。可从模型表面点选加球，或手工选择节点。</p>}
      </div>}
      {focus ? <>
        {pending && <strong>{pending.source} · 待确认</strong>}
        <ZoneFields zone={focus} picker={picker} partOptions={props.partOptions} locked={isLocked || !!disabled} change={zone => {
          edit({ zone, source: pending?.source ?? '编辑', original })
          tell('当前改动只在试触中预览，确认后应用到草稿。')
        }} />
        {error && <p role="alert">{error}</p>}
        {pending ? <div className="spatial-row">
          <button type="button" className="spatial-primary" disabled={!!error || disabled || isLocked}
            onClick={commit}>{pending.source === '编辑' ? '应用修改' : '加入草稿'}</button>
          <button type="button" onClick={() => { edit(undefined); tell('已放弃这次改动。') }}>放弃改动</button>
        </div> : <div className="spatial-row">
          <button type="button" disabled={disabled} onClick={() => {
            const next = new Set(locked)
            if (isLocked) next.delete(focus.id)
            else next.add(focus.id)
            if (props.annotations) props.annotations.lock(focus.id, !isLocked)
            else lock(next)
            tell(isLocked ? '本条已解锁。' : props.annotations ? '已在草稿中锁定此条。' : '本次编辑期间锁定此条，仍可试触。')
          }}>{isLocked ? '解锁本条' : '锁定本条'}</button>
          <button type="button" disabled={disabled || isLocked} onClick={() => {
            onChange(zones.filter(z => z.id !== focus.id))
            tell('已从草稿移除此条。')
          }}>移除绑定</button>
        </div>}
      </> : <p>还没有绑定。先尝试离线识别，或点选模型表面添加第一个球体。</p>}
    </div>
  </section>
}

function ModelSession(props: SpatialEditorProps) {
  const { packId, revision } = props
  const [model] = useState(props.model)
  const [attempt, retry] = useState(0)
  const [state, setState] = useState<Session | string>()
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    function fail(message: string) {
      if (signal.aborted) return
      controller.abort()
      setState(message)
    }
    void loadModel(packId, model, revision, fail, signal, 'inspect').then(scene => {
      if (signal.aborted) { scene.dispose(); return }
      const picker = scene.spatial
      if (!picker) { fail('当前模型无法标定三维部位。'); return }
      setState({ scene, picker, fail })
    }).catch(error => {
      if (error === '模型已更换，请重新预检。') {
        fail('模型已更换，请关闭工作台并重新选择形象。')
        return
      }
      const known = error instanceof Error && /^(当前窗口的三维画布已满|当前环境无法创建 WebGL)/.test(error.message)
      fail(known ? error.message : '三维模型加载失败，请检查模型或 WebGL 2 支持。')
    })
    // loadModel owns the reservation and the scene until its signal aborts.
    return () => controller.abort()
  }, [packId, model, revision, attempt])

  if (typeof state === 'string') return <div className="spatial-editor">
    <p role="alert">{state}</p>
    <button type="button" onClick={() => { setState(undefined); retry(attempt + 1) }}>重试加载模型</button>
  </div>
  return state ? <Bindings {...props} {...state} /> : <p role="status">正在读取本地三维模型…</p>
}

export function SpatialEditor(props: SpatialEditorProps) {
  const { packId, model, revision, visionOwner } = props
  return <ModelSession key={JSON.stringify([packId, model.assetId, model.type, revision, visionOwner])} {...props} />
}
