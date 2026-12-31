import { useEffect, useRef, useState } from 'react'
import type { ActionId } from '../../appearance/actionProtocol'
import { actionPose } from '../../appearance/actions'
import { contentBounds, projectContact } from '../../appearance/atomic'
import { Fairy, WardrobeFrame } from '../../appearance/Fairy'
import { usePeekOffset } from '../../pet/interactionPhase'
import { interactionId } from '../../appearance/interactions'
import { getFrame } from '../../appearance/frame'
import { modelContact, selectModelTake } from '../../appearance/model3d'
import { ScorePreview } from '../../play/ScorePreview'
import { stagePlan } from '../../play/stagePlan'
import { failure } from '../LibraryEditor'
import { fallback, handoff, sequence, type Finding, type Row, type Side, type Step, type Target } from './interactionReview'

export type Checks = Map<ActionId, Finding>

function Actor({ target, action, result, still, side }: {
  target: Target; action: ActionId; result?: Finding; still: boolean; side?: Side
}) {
  const root = useRef<HTMLDivElement>(null)
  const peek = !still && /^interaction:edge-(hide|peek)/.test(action) ? side : undefined
  usePeekOffset(root, peek)
  const [notice, report] = useState('')
  const [points, mark] = useState<{ id: string; x: number; y: number }[]>()
  const { packId, pet } = target
  const plan = result?.plan
  const mode = pet?.modelSettings ?? undefined
  const marker = result?.contact
  function align(canvas: HTMLCanvasElement) {
    const frame = getFrame(canvas)
    // A real one-frame sheet reports static playback but still owns its
    // contact points. A substitute poster carries no frame markers.
    if (!frame || frame.placeholder || !marker || !plan || !packId ||
      (frame.fallback && !frame.interaction?.markers?.length)) return mark(undefined)
    const ids = action === 'interaction:ledge-hang' ? ['left-hand', 'right-hand'] : [marker]
    const take = frame.project && plan.modelBinding?.packId === packId && plan.modelBinding.revision
      ? selectModelTake(plan, packId, mode, new Map(), 0) : undefined
    const bounds = !frame.project && plan.candidates[0] && contentBounds(frame)
    const next = ids.flatMap(id => {
      const joint = take && modelContact(take, action, id)
      const point = joint ? frame.project?.(joint) : bounds ? projectContact(plan.candidates[0]!, id, bounds) : undefined
      return point && point.x >= 0 && point.y >= 0 && point.x <= 1 && point.y <= 1 ? [{ id, ...point }] : []
    })
    mark(old => old?.length === next.length && next.every((point, i) =>
      point.id === old[i]!.id && point.x === old[i]!.x && point.y === old[i]!.y) ? old : next)
  }
  return <div className="as-actor">
    <strong>{target.label}</strong>
    <div ref={root} data-peek-demo={peek}><div className="as-picture">
      {plan && packId ? <WardrobeFrame packId={packId} instanceId={pet?.id} action={action} plan={plan}
        sourceId="builtin" size={128} modelSettings={mode} candidate={0} listen={false} still={still}
        onNotice={report} onPaint={align} onInvalidate={() => mark(undefined)} /> :
        <Fairy target="interaction-preview" appearance={pet?.appearance ?? 'codex'} size={128}
          action={fallback(action)} pose={actionPose(fallback(action))} still={still} />}
      {points?.map(point => <span key={point.id} className="as-reticle" aria-label={'素材接点 ' + point.id} role="img"
        style={{ left: point.x * 100 + '%', top: point.y * 100 + '%' }} />)}
    </div></div>
    <code>{action}</code>
    <small>{result?.detail ?? (packId ? '方案读取中，仅示意' : '内置姿态示意，不计入专用素材')}</small>
    {notice && <p className="fs-warning">{notice}</p>}
  </div>
}

interface Props {
  row: Row
  target: Target
  peer?: Target
  results: Checks
  others: Checks
}

function precision(giver: Target, receiver: Target | undefined, from: Checks, to: Checks) {
  const send = from.get('duet:give')?.plan, receive = to.get('duet:open')?.plan
  if (!giver.pet || !receiver?.pet || !send || !receive)
    return '选择两只已启用且穿戴角色包的精灵才能校准交接。'
  const cast = [giver.pet, receiver.pet]
  const score = handoff(send, receive)
  try {
    stagePlan(score, cast)
    return { cast, score }
  } catch (error) { return failure(error) }
}

export function InteractionStage({ row, target, peer, results, others }: Props) {
  const [side, setSide] = useState<Side>(row.id.endsWith('-right') ? 'right' : 'left')
  const [hard, choose] = useState(['land-hard', 'collision', 'dizzy'].includes(row.info?.key ?? ''))
  const [swap, exchange] = useState(false)
  const [exact, calibrate] = useState(false)
  const [run, show] = useState<{ steps: Step[]; index: number }>()
  const still = !!globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  const group = row.group
  const duo = group === 'duo'
  const playing = run?.steps[run.index]
  const id = playing?.id ?? row.id
  const partner = playing?.partner ?? (id === 'duet:open' ? 'duet:give' : id === 'duet:give' ? 'duet:open' : id)
  const [actor, other] = swap && peer ? [peer, target] : [target, peer]
  const [from, to] = swap && peer ? [others, results] : [results, others]
  const transfer = duo && precision(actor, other, from, to)
  const start = (steps: Step[]) => { calibrate(false); show({ steps, index: 0 }) }
  useEffect(() => {
    if (!playing || !run || !playing.ms) return
    const timer = window.setTimeout(() => {
      if (run.index + 1 < run.steps.length) show({ ...run, index: run.index + 1 })
      else show({ steps: [{ ...playing, ms: 0 }], index: 0 })
    }, playing.ms)
    return () => window.clearTimeout(timer)
  }, [run, playing])
  useEffect(() => {
    const hide = () => { if (document.hidden) { show(undefined); calibrate(false) } }
    document.addEventListener('visibilitychange', hide)
    return () => document.removeEventListener('visibilitychange', hide)
  }, [])
  return <section className="as-card as-rehearsal" aria-label="互动试演">
    <strong>静音试演 · {playing?.label ?? row.atom.name}</strong>
    <p>选中步骤单独预览。连续试演使用模拟时钟和已保存的首个候选，不移动桌面窗口或调用模型。</p>
    <div className="fs-row">
      {(group === 'edge' || group === 'ledge') && <label>{group === 'edge' ? '模拟屏边' : '移动方向'}
        <select value={side} onChange={e => {
          const next = e.target.value as Side
          setSide(next)
          if (row.info?.directional) start([{
            id: interactionId(row.info.key, next), label: row.info.name + (next === 'left' ? ' · 左' : ' · 右'), ms: 0,
          }])
          else show(undefined)
        }}>
          <option value="left">左侧</option><option value="right">右侧</option>
        </select>
      </label>}
      {group === 'flight' && <label>模拟落地<select value={hard ? 'hard' : 'soft'}
        onChange={e => { choose(e.target.value === 'hard'); show(undefined) }}>
        <option value="soft">轻落地</option><option value="hard">反弹与重落地</option>
      </select></label>}
      {duo && <button type="button" disabled={!peer} onClick={() => { exchange(!swap); show(undefined) }}>交换分工</button>}
      <button type="button" onClick={() => start(sequence(group, side, hard))}>连续试演</button>
      <button type="button" disabled={!run} onClick={() => show(undefined)}>回到选中步骤</button>
    </div>
    {exact && transfer && typeof transfer !== 'string' ?
      <ScorePreview {...transfer} draftSource="builtin" still={still} close={() => calibrate(false)} /> :
      <div className={'as-simulation ' + group + ' ' + side}>
        <Actor key={actor.key + id} target={actor} side={group === 'edge' ? side : undefined} action={id} result={from.get(id)} still={still} />
        {duo && other && <Actor key={other.key + partner} target={other} action={partner} result={to.get(partner)} still={still} />}
      </div>}
    {duo ? typeof transfer === 'string'
      ? <p className="fs-warning">简化分工演示 · {transfer} 递出方需 release，接收方需 catch。请在精灵图或三维片段中标明接点。</p>
      : <button type="button" onClick={() => { show(undefined); calibrate(true) }}>按接点校准交接</button>
      : <div className="fs-row">
        {group === 'ledge' && <button type="button" onClick={() => start(sequence('flight', side, false))}>移除支撑</button>}
        {group === 'edge' && <>
          <button type="button" onClick={() => start(sequence('edge', side, false).slice(2, 3))}>模拟靠近</button>
          <button type="button" onClick={() => start(sequence('edge', side, false).slice(3))}>模拟移开</button>
        </>}
        <button type="button" onClick={() => start([{ id: 'core:dragging', label: '重新抓取', ms: 0 }])}>中途抓取</button>
      </div>}
    <small>虚线为对齐参考，十字标出首个可定位接点，悬挂时同时标出双手。{still && '系统已开启减动，逐段显示静态示意。'}</small>
  </section>
}
