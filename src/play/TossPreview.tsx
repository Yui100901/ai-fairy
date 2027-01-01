import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { actionPose } from '../appearance/actions'
import { interactionFor, interactionId } from '../appearance/interactions'
import { useInteractionReceipt } from '../pet/interactionReceipt'
import { CoveredPreviews } from '../appearance/previewVisibility'
import { tossWaitMs } from '../appearance/tossImages'
import { phaseAt, TossReport, useTossReport } from './tossReport'
import { Fairy } from '../appearance/Fairy'
import type { Profile } from '../profiles/model'
import type { Work } from '../studio/model'
import { presets, sideImpacts, type Physics, type SideImpact } from '../social/physics'
import type { LiftInput } from '../appearance/pack'
import { canRehearse, interpolate, rehearseLift, stepMs, unavailable, useTossPlan, type Point, type TossInput } from './tossSimulation'
import { useStill } from './Playroom'
import './toss.css'

function latestWall(frames: Point[], index: number) {
  for (let i = Math.min(index, frames.length - 1); i >= 0; i--) {
    if (frames[i]!.wall) return frames[i]!.wall
  }
}

export function TossPreview({ pet, still, preferences }: {
  pet: Profile | Work; still?: boolean
  preferences?: Pick<import('../social/model').Preferences, 'physics' | 'sideImpact'>
}) {
  const reduced = useStill(still)
  const [preset, choose] = useState<Physics>(preferences?.physics ?? 'normal')
  const [side, setSide] = useState<SideImpact>(preferences?.sideImpact ?? 'bounce')
  const [held, hold] = useState(false)
  const [speed, setSpeed] = useState(950)
  const [height, setHeight] = useState(340)
  const covered = useContext(CoveredPreviews)
  const revision = 'generation' in pet ? pet.generation : undefined
  const ownerRevision = 'revision' in pet ? pet.revision : undefined
  const session = useMemo(() => ({}), [pet.id, pet.packId, pet.appearance, revision, ownerRevision,
    preferences?.physics, preferences?.sideImpact, pet.modelSettings?.mode, reduced])
  const [request, run] = useState<{ session: object; input: TossInput }>()
  const response = useTossPlan(request?.session === session && !covered ? request.input : undefined)
  const plan = response?.plan
  const lift = useMemo(() => plan && held && !reduced ? rehearseLift(height) : [], [plan, held, reduced, height])
  const frames = useMemo(() => plan ? [...lift, ...interpolate(plan)] : [], [plan, lift])
  const [index, seek] = useState(0)
  const [round, restart] = useState(0)
  const root = useRef<HTMLDivElement>(null)
  const end = frames.length - 1
  const hard = frames[end]?.phase === 'land-hard'
  const last = hard && !reduced ? end + Math.ceil(interactionFor('land-hard')!.durationMs / stepMs) : end
  const { report, previous, archive, image, painted } = useTossReport(pet, frames, last, index, reduced, round, !!request)
  const ready = reduced || !!report
  const frame = ready ? frames[reduced ? end : Math.min(index, end)] : undefined
  const phase = phaseAt(frame, index, end, last)
  const wall = latestWall(frames, reduced ? end : index)
  const action = phase && interactionFor(phase)
  const actionId = action && interactionId(action.key, wall?.right ? 'right' : 'left')
  const receipt = useInteractionReceipt(root, String(round), actionId)
  useLayoutEffect(() => {
    choose(preferences?.physics ?? 'normal')
    setSide(preferences?.sideImpact ?? 'bounce')
    run(undefined)
  }, [session])
  useEffect(() => {
    if (!request) return
    // The studio folds its preview with <details> instead of unmounting it.
    const section = root.current?.closest('details')
    const cancel = () => run(undefined)
    const stop = () => { if (covered || document.hidden || (section && !section.open)) cancel() }
    stop()
    window.addEventListener('pagehide', cancel)
    document.addEventListener('freeze', cancel)
    document.addEventListener('visibilitychange', stop)
    section?.addEventListener('toggle', stop)
    return () => {
      window.removeEventListener('pagehide', cancel)
      document.removeEventListener('freeze', cancel)
      document.removeEventListener('visibilitychange', stop)
      section?.removeEventListener('toggle', stop)
    }
  }, [request, covered])
  useEffect(() => {
    if (!report || !frames.length || reduced) return
    const start = report.started
    let id = requestAnimationFrame(tick)
    function tick() {
      const i = Math.floor((performance.now() - start) / stepMs)
      seek(Math.min(i, last))
      if (i < last) id = requestAnimationFrame(tick)
    }
    return () => cancelAnimationFrame(id)
  }, [frames, reduced, last, report?.started])
  const turn = reduced ? 0 : plan?.spin ?? 0
  if (!canRehearse()) return <p role="status">{unavailable}</p>
  return <div className="toss-preview" ref={root}>
    <p>独立静音试抛。不会移动桌面精灵或修改偏好。要启用请到本只设置的「桌面物理」。</p>
    <small>{preferences ? '从本只已保存偏好开始。' : '从默认参数开始。'}仅模拟单屏空舞台，不含真实屏幕接缝、遮挡、窗沿、额度条和伙伴接住。合速度低于 650 像素/秒时按轻放处理。</small>
    <label>试抛预设<select value={preset} onChange={e => { choose(e.target.value as Physics); run(undefined) }}>
      {Object.entries(presets).map(([id, item]) => <option key={id} value={id}>{item.name}</option>)}
    </select></label>
    <label>试抛侧碰<select value={side} onChange={e => { setSide(e.target.value as SideImpact); run(undefined) }}>
      {Object.entries(sideImpacts).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
    </select></label>
    <label>水平初速 {speed} 像素/秒<input type="range" min={-1600} max={1600} step={50} value={speed}
      onChange={e => { setSpeed(e.target.valueAsNumber); run(undefined) }} /></label>
    <label>起始高度 {height} 像素<input type="range" min={20} max={600} step={20} value={height}
      onChange={e => { setHeight(e.target.valueAsNumber); run(undefined) }} /></label>
    <label><input type="checkbox" checked={held} onChange={e => { hold(e.target.checked); run(undefined) }} />先提起、急晃、久提再松手</label>
    {held && <small>缺图时按目录回退。停止或换装会取消本轮，减动时只显示终点。</small>}
    <button type="button" onClick={() => {
      archive()
      seek(0)
      restart(n => n + 1)
      run({ session, input: { preset, speed, height, side } })
    }}>开始试抛</button>
    {request && <button type="button" onClick={() => run(undefined)}>停止试抛</button>}
    {response?.error && <p role="status">{response.error}</p>}
    {request && !response && <small>正在试算…</small>}
    {plan && !ready && <small role="status">正在准备试抛动作，最多等待 {tossWaitMs} 毫秒…</small>}
    {frame && <>
      <div className="toss-stage">
        <div style={{ left: 50 + frame.x / 14 + '%', bottom: frame.y / 9 + '%',
          rotate: (turn * Math.max(0, Math.min(index, end) - lift.length) /
            Math.max(1, end - lift.length)) + 'deg' }}>
          <Fairy tossImage={image} onPaint={painted} tossOwner={pet.id} ownerRevision={ownerRevision}
            {...('generation' in pet ? { target: 'home', instanceId: pet.id, revision: pet.generation }
              : { target: 'work/' + pet.id })} packId={pet.packId} modelSettings={pet.modelSettings ?? undefined}
            appearance={pet.appearance} pose={actionPose(action?.fallback ?? (frame.edge ? 'idle' : 'dragging'))}
            lift={held && !reduced && frame.phase && ['lift','swing','shake','long','release'].includes(frame.phase)
              ? { round, grip: { x: .43, y: .26 }, phase: frame.phase as LiftInput['phase'], tilt: frame.tilt ?? 0 } : undefined}
            action={actionId ?? (frame.edge ? 'idle' : 'dragging')} sourceId={action ? 'builtin' : undefined} round={round} still={reduced} size={54} />
        </div>
      </div>
      <output>{frame.edge ? sideImpacts[frame.edge] : phase === 'land-soft' ? '轻轻落地' : phase === 'dizzy' ? '重落地后眩晕' :
        action?.name ?? '拖动'} · 轨迹时长 {end * stepMs} 毫秒</output>
      {wall && <small>{wall.right ? '右' : '左'}侧碰撞 · 水平速度 {Math.round(wall.incoming)} → {Math.round(wall.outgoing)} 像素/秒
        {plan?.reference && '（固定 32% 对照 ' + Math.round(plan.reference.outgoing) +
          '，首次反弹后于 ' + plan.reference.ms + ' 毫秒落地，水平偏移 ' + plan.reference.x + ' 像素）'}</small>}
      {action && receipt && <small>{receipt}</small>}
      {report && <TossReport report={report} />}
      {previous && <TossReport report={previous} past />}
    </>}
  </div>
}
