import { useState } from 'react'
import type { Pair } from './model'

const labels = [
  ['affection', '喜爱'], ['trust', '信任'], ['fear', '畏惧'],
  ['dependence', '依赖'], ['rivalry', '竞争'], ['resentment', '不满'],
] as const

export function PartnerAttitudes({pair, sourceId, source, partner, eventLabels}: {
  pair: Pair; sourceId: string; source: string; partner: string; eventLabels: Record<string,string>
}) {
  const [reverse, flip] = useState(false)
  const row = (sourceId === pair.a) !== reverse ? pair.aToB : pair.bToA
  const date = row && row.updatedAt > 0 ? new Date(row.updatedAt).toLocaleString('zh-CN') : undefined
  return <details className="life-album">
    <summary>双方态度 · 分方向查看</summary>
    <div className="life-row">
      <label>查看方向<select value={reverse ? 'reverse' : 'forward'} onChange={e => flip(e.target.value === 'reverse')}>
        <option value="forward">{source} → {partner}</option>
        <option value="reverse">{partner} → {source}</option>
      </select></label>
    </div>
    {pair.paused ? <p>这对伙伴已暂停。恢复后才会使用已有记录。</p> :
      row?.version === 1 ? <>
        <div className="life-row">
          {labels.map(([key, label]) => <span key={key}>{label} {row[key] === undefined ? '未知' : Number(row[key].toFixed(2))}</span>)}
        </div>
        <p>最近更新 · {Object.hasOwn(eventLabels, row.lastEvent) ? eventLabels[row.lastEvent] : '已完成的合作'}
          {date && ' · ' + date} · 有效经历 {row.experiences?.length ?? 0} 条</p>
      </> : <p>这个方向尚无可用记录。开启本只心理系统并完成互动后才可记录。</p>}
    <p>熟悉度由双方共享。每个方向的态度只属于发出方，未知值没有参与判断。</p>
  </details>
}
