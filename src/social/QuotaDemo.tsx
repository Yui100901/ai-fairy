import { useState } from 'react'
import './quotaDemo.css'

const notes = {
  '落在上面': '脚底与条顶对齐，可以坐下。',
  '从下撞击': '碰到条底，反弹一次。',
  '擦边': '身体中心没有落在条上，继续下落。',
  '轻敲': '只点亮摘要，不查询额度。',
  '撤销授权': '支撑消失，回到原放置点。',
}

// Deliberately independent of every real quota and window API.
export function QuotaDemo() {
  const [step, set] = useState<keyof typeof notes>('落在上面')
  return <details>
    <summary>固定额度条 · 静音预演</summary>
    <p>模拟读数。桌面需要开启重力与抛掷，已有有效额度摘要，且单只窗口能独立定位和点透。否则维持悬停摘要。</p>
    <div className="quota-sample" aria-hidden="true" data-step={step}>
      <i />
      {step !== '撤销授权' && <span>5 小时　余 0%</span>}
    </div>
    <div className="life-row">{(Object.keys(notes) as (keyof typeof notes)[]).map(key =>
      <button type="button" aria-pressed={step === key} key={key} onClick={() => set(key)}>{key}</button>)}</div>
    <p aria-live="polite">{notes[step]}</p>
  </details>
}
