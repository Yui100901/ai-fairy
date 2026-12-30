import { useEffect, useState } from 'react'
import { actionPose, type Action } from '../appearance/actions'
import { Fairy } from '../appearance/Fairy'
import type { Profile } from '../profiles/model'
import type { Work } from '../studio/model'
import { presets, type Physics } from '../social/physics'
import { useStill } from './Playroom'
import './toss.css'

type Point = { x: number; y: number; action: Action }

// Local rehearsal against a fixed 1100 × 600 stage. It has no reference to a
// desktop host, absolute coordinates, utterance scheduler or gesture channel.
export function rehearse(preset: Physics, speed: number, height: number) {
  const { gravity, bounce } = presets[preset]
  const frames: Point[] = [{ x: 0, y: height, action: 'dragging' }]
  let x = 0, y = height, vx = speed, vy = -Math.abs(speed) * .4
  let hits = 0, peak = 0, struck = 0
  for (let i = 1; i <= 400; i++) {
    x += vx * .01
    if (Math.abs(x) > 550) {
      x = Math.sign(x) * 550
      vx *= hits < 3 ? -.32 : 0
      hits++
      struck = i + 10
    }
    vy += gravity * .01
    if (preset === 'glide' && vy > 400) {
      vy = 400
      vx *= .986
    }
    y -= vy * .01
    if (y > 600) {
      y = 600
      vy *= -.16
      hits++
      struck = i + 10
    }
    if (y <= 0) {
      y = 0
      peak = Math.max(peak, vy)
      if (vy * bounce <= 140 || hits >= 3) {
        frames.push({ x, y, action: peak > 1000 ? 'tired' : 'happy' })
        break
      }
      hits++
      struck = i + 10
      vy *= -bounce
      vx *= .68
    }
    frames.push({ x, y, action: i < struck ? 'touched' : 'moving' })
  }
  return frames
}

export function TossPreview({ pet, still }: { pet: Profile | Work; still?: boolean }) {
  const reduced = useStill(still)
  const [preset, choose] = useState<Physics>('normal')
  const [speed, setSpeed] = useState(950)
  const [height, setHeight] = useState(340)
  const [frames, run] = useState<Point[]>([])
  const [index, seek] = useState(0)
  const end = frames.length - 1
  const frame = frames[reduced ? end : index]
  useEffect(() => {
    if (!frames.length || reduced) return
    const start = performance.now()
    let id = requestAnimationFrame(tick)
    function tick() {
      const i = Math.floor((performance.now() - start) / 10)
      seek(Math.min(i, end))
      if (i < end) id = requestAnimationFrame(tick)
    }
    return () => cancelAnimationFrame(id)
  }, [frames, reduced, end])
  const turn = !reduced && end > 48 && Math.abs(speed) >= 650 && (preset === 'spring' || preset === 'normal')
  return <div className="toss-preview">
    <p>独立静音试抛。不会移动桌面精灵或修改偏好。要启用请到本只设置的「用户互动」。</p>
    <label>试抛预设<select value={preset} onChange={e => { choose(e.target.value as Physics); run([]) }}>
      {Object.entries(presets).map(([id, item]) => <option key={id} value={id}>{item.name}</option>)}
    </select></label>
    <label>水平初速 {speed} 像素/秒<input type="range" min={-1600} max={1600} step={50} value={speed}
      onChange={e => { setSpeed(e.target.valueAsNumber); run([]) }} /></label>
    <label>起始高度 {height} 像素<input type="range" min={20} max={600} step={20} value={height}
      onChange={e => { setHeight(e.target.valueAsNumber); run([]) }} /></label>
    <button type="button" onClick={() => { seek(0); run(rehearse(preset, speed, height)) }}>开始试抛</button>
    {frame && <>
      <div className="toss-stage">
        <div style={{ left: 50 + frame.x / 14 + '%', bottom: frame.y / 9 + '%',
          rotate: (turn ? Math.sign(speed) * 360 * index / end : 0) + 'deg' }}>
          <Fairy {...('generation' in pet ? { target: 'home', instanceId: pet.id, revision: pet.generation }
            : { target: 'work/' + pet.id })} packId={pet.packId} modelSettings={pet.modelSettings ?? undefined}
            appearance={pet.appearance} pose={actionPose(frame.action)} action={frame.action} still={reduced} size={54} />
        </div>
      </div>
      <output>{frame.action === 'tired' ? '硬着陆，晕乎乎…' : frame.action === 'happy' ? '轻轻落地' :
        frame.action === 'touched' ? '碰撞' : preset === 'glide' ? '滑翔' : '腾空'} · 总时长 {end * 10} 毫秒</output>
    </>}
  </div>
}
