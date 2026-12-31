import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { actionPose } from '../appearance/actions'
import { interactionFor } from '../appearance/interactions'
import { useInteractionReceipt } from '../pet/interactionReceipt'
import { Fairy } from '../appearance/Fairy'
import type { Profile } from '../profiles/model'
import type { Work } from '../studio/model'
import { presets, type Physics } from '../social/physics'
import type { LiftInput } from '../appearance/pack'
import { rehearse, rehearseLift, stepMs, type Point } from './tossSimulation'
export { rehearse } from './tossSimulation'
import { useStill } from './Playroom'
import './toss.css'

export function TossPreview({ pet, still }: { pet: Profile | Work; still?: boolean }) {
  const reduced = useStill(still)
  const [preset, choose] = useState<Physics>('normal')
  const [held, hold] = useState(false)
  const [speed, setSpeed] = useState(950)
  const [height, setHeight] = useState(340)
  const [frames, run] = useState<Point[]>([])
  const [index, seek] = useState(0)
  const [round, restart] = useState(0)
  const root = useRef<HTMLDivElement>(null)
  const end = frames.length - 1
  const hard = frames[end]?.phase === 'land-hard'
  const last = hard && !reduced ? end + Math.ceil(interactionFor('land-hard')!.durationMs / stepMs) : end
  const frame = frames[reduced ? end : Math.min(index, end)]
  const phase = last > end && index >= last ? 'dizzy' : frame?.phase
  const action = phase && interactionFor(phase)
  const receipt = useInteractionReceipt(root, String(round), action?.id)
  const revision = 'generation' in pet ? pet.generation : undefined
  useLayoutEffect(() => { run([]) }, [pet.id, pet.packId, pet.appearance, revision])
  useEffect(() => {
    if (!frames.length) return
    const stop = () => { if (document.hidden) run([]) }
    document.addEventListener('visibilitychange', stop)
    return () => document.removeEventListener('visibilitychange', stop)
  }, [frames])
  useEffect(() => {
    if (!frames.length || reduced) return
    const start = performance.now()
    let id = requestAnimationFrame(tick)
    function tick() {
      const i = Math.floor((performance.now() - start) / stepMs)
      seek(Math.min(i, last))
      if (i < last) id = requestAnimationFrame(tick)
    }
    return () => cancelAnimationFrame(id)
  }, [frames, reduced, last])
  const turn = !reduced && end > 48 && Math.abs(speed) >= 650 && (preset === 'spring' || preset === 'normal')
  return <div className="toss-preview" ref={root}>
    <p>独立静音试抛。不会移动桌面精灵或修改偏好。要启用请到本只设置的「用户互动」。</p>
    <label>试抛预设<select value={preset} onChange={e => { choose(e.target.value as Physics); run([]) }}>
      {Object.entries(presets).map(([id, item]) => <option key={id} value={id}>{item.name}</option>)}
    </select></label>
    <label>水平初速 {speed} 像素/秒<input type="range" min={-1600} max={1600} step={50} value={speed}
      onChange={e => { setSpeed(e.target.valueAsNumber); run([]) }} /></label>
    <label>起始高度 {height} 像素<input type="range" min={20} max={600} step={20} value={height}
      onChange={e => { setHeight(e.target.valueAsNumber); run([]) }} /></label>
    <label><input type="checkbox" checked={held} onChange={e => { hold(e.target.checked); run([]) }} />先提起、急晃、久提再松手</label>
    {held && <small>缺图时按目录回退。停止或换装会取消本轮，减动时只显示终点。</small>}
    <button type="button" onClick={() => { seek(0); restart(n => n + 1)
      run([...(held && !reduced ? rehearseLift(height) : []), ...rehearse(preset, speed, height)])
    }}>开始试抛</button>
    {frame && <>
      <button type="button" onClick={() => run([])}>停止试抛</button>
      <div className="toss-stage">
        <div style={{ left: 50 + frame.x / 14 + '%', bottom: frame.y / 9 + '%',
          rotate: (turn ? Math.sign(speed) * 360 * Math.max(0, Math.min(index, end) - (held ? 350 : 0)) /
            Math.max(1, end - (held ? 350 : 0)) : 0) + 'deg' }}>
          <Fairy {...('generation' in pet ? { target: 'home', instanceId: pet.id, revision: pet.generation }
            : { target: 'work/' + pet.id })} packId={pet.packId} modelSettings={pet.modelSettings ?? undefined}
            appearance={pet.appearance} pose={actionPose(action?.fallback ?? 'dragging')}
            lift={held && !reduced && frame.phase && ['lift','swing','shake','long','release'].includes(frame.phase)
              ? { round, grip: { x: .43, y: .26 }, phase: frame.phase as LiftInput['phase'], tilt: frame.tilt ?? 0 } : undefined}
            action={action?.id ?? 'dragging'} sourceId={action ? 'builtin' : undefined} round={round} still={reduced} size={54} />
        </div>
      </div>
      <output>{phase === 'land-soft' ? '轻轻落地' : phase === 'dizzy' ? '重落地后眩晕' :
        action?.name ?? '拖动'} · 轨迹时长 {end * stepMs} 毫秒</output>
      {action && receipt && <small>{receipt}</small>}
    </>}
  </div>
}
