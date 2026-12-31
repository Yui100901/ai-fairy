import { useState } from 'react'
import './quotaDemo.css'

const notes = {
  '落在上面': '脚底与条顶对齐，可以坐下。',
  '从下撞击': '碰到条底，反弹一次。',
  '擦边': '身体中心没有落在条上，继续下落。',
  '轻敲': '只点亮摘要，不查询额度。',
  '撤销授权': '支撑消失，回到原放置点。',
}
const conditions = {
  '可以固定': '',
  '上方空间不足': '条上方放不下整个窗口，继续下落。',
  '未开启重力': '未开启重力与抛掷，只在悬停时显示摘要。',
  '无法定位或点透': '无法可靠定位或点透，只在悬停时显示摘要。',
  '固定位置或减动': '已固定精灵位置或降低动态效果，只在悬停时显示摘要。',
  '读数已过期': '没有有效读数，撤下额度条和悬停摘要。',
}
type Step = keyof typeof notes
type Condition = keyof typeof conditions

// Deliberately independent of every real quota and window API.
export function QuotaDemo() {
  const [step, set] = useState<Step>('落在上面')
  const [condition, choose] = useState<Condition>('可以固定')
  const [round, replay] = useState(0)
  const removed = step === '撤销授权' || condition === '读数已过期'
  const misses = condition === '上方空间不足' && step === '落在上面'
  const readonly = !removed && condition !== '可以固定' && condition !== '上方空间不足'
  const scene = removed ? '撤销授权' : readonly ? '悬停' : misses ? '擦边' : step
  const reason = readonly || misses || condition === '读数已过期' ? conditions[condition] : notes[step]
  return <details>
    <summary>固定额度条 · 静音预演</summary>
    <p>使用模拟读数。桌面需要开启重力与抛掷，有有效额度摘要，且单只窗口能独立定位和点透。</p>
    <label>模拟条件<select value={condition} onChange={event => {
      choose(event.target.value as Condition)
      set('落在上面')
      replay(n => n + 1)
    }}>
      {Object.keys(conditions).map(key => <option key={key}>{key}</option>)}
    </select></label>
    <div className="quota-sample" key={round} aria-hidden="true" data-step={scene}>
      <i />
      {!removed && <span>5 小时　余 0%</span>}
    </div>
    <div className="life-row">{(Object.keys(notes) as Step[]).map(key =>
      <button type="button" aria-pressed={step === key} key={key}
        onClick={() => { set(key); replay(n => n + 1) }}>{key}</button>)}</div>
    <p aria-live="polite">{reason}</p>
  </details>
}
