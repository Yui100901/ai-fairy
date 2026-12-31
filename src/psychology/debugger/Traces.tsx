import { useState } from 'react'
import type { NativeTrace, TraceResource } from '../bridge'
import { events, number, percent, reason } from './labels'

const stage = {event: '刺激', decision: '决策', execution: '执行', settlement: '结算'}
const metrics: Record<string, string> = {
  speed:'支持语速', pitch:'支持音高', emotion:'支持情感', instructions:'支持指令',
  fixed:'保留固定项', unsupported:'忽略不支持项', adjusted:'应用语气', needsGrant:'合成需授权',
  revision:'配置版本',summaryTrait:'公开性格词',summaryFeelings:'感受项数',summaryEvent:'可见事件',
  baseWeight:'基础权重', preference:'偏好', fixedWeight:'固定权重', variantWeight:'表现权重',
  cooldownMs:'冷却 ms', priority:'优先级', randomIndex:'抽签序号', omitted:'超出明细上限，省略条数',
  base: '基础权重', bias: '偏好', utility: '效用', conditional: '行动中占', probability: '实际概率',
  contribution: '记忆修正', remainingMs: '剩余 ms', fallback: '替代', chosen: '选中', chance: '行动率', quiet: '安静',
  temperature: '温度', draw: '抽签值', before: '原值', after: '新值', applied: '实际变化',
  source: '来源序号', remaining:'来源剩余', raw:'未裁剪合计', clipped:'裁剪', limited:'限幅', requested: '请求变化', delta: '增量', anger: '生气率', count: '次数', quick:'快速连戳', locked: '锁定',
}
function Metrics({values}: {values?: Record<string, number>}) {
  return <span>{Object.entries(values ?? {}).map(([key, value]) =>
    ' · ' + (Object.hasOwn(metrics, key) ? metrics[key] : key) + ' ' +
      (['conditional','probability','chance','quiet','anger'].includes(key) ? percent(value) : number(value)))}</span>
}
const roles = {initiator:'发起者',responder:'回应者',observer:'旁观者',relay:'接力者'}
function Resource({item,label}:{item:TraceResource;label:string}) {
  return <span> · {label} {item.sourceId}/{item.actionId}
    {item.roles?.map(role=>' · '+roles[role])}</span>
}
export function Traces({rows}: {rows: NativeTrace[]}) {
  const [scene, setScene] = useState('')
  const [filter, setFilter] = useState('')
  const [from, setFrom] = useState(0)
  const chains = new Map<string, NativeTrace[]>()
  for (const item of rows.slice(-100).reverse()) {
    const chain = chains.get(item.traceId) ?? []
    chain.unshift(item)
    chains.set(item.traceId, chain)
  }
  const groups = [...chains.values()].filter(chain => chain.some(item =>
    (!scene || item.kind === scene) && item.at >= from &&
    [item.reason, ...item.rows?.flatMap(row => [row.reason,row.id,
      row.requested?.actionId ?? '',row.actual?.actionId ?? '',...row.terms?.map(t=>t.field) ?? []]) ?? []]
      .some(value => value.includes(filter) || reason(value).includes(filter))))
  return <details open>
    <summary>现场事件 · {rows.length} 条</summary>
    <div className="mind-controls">
      <label>按场景筛选<select value={scene} onChange={e => setScene(e.target.value)}>
        <option value="">全部场景</option>
        {[...new Set(rows.map(row => row.kind))].map(key => <option key={key} value={key}>{events[key]}</option>)}
      </select></label>
      <label>原因或规则<input type="search" value={filter} onChange={e => setFilter(e.target.value)}/></label>
      <label>起始毫秒<input type="number" min={0} value={from} onChange={e => setFrom(Math.max(0, +e.target.value))}/></label>
    </div>
    {!groups.length && <p>暂无符合条件的记录。</p>}
    {groups.map(chain => <details key={chain[0]!.traceId}>
      <summary>{events[chain[0]!.kind]} · {chain[0]!.at} ms · {reason(chain.at(-1)!.reason)}</summary>
      {chain.map((entry,i) => <article key={i}>
        <b>{stage[entry.stage]} · {entry.source} · {reason(entry.reason)}</b>
        <p>状态 {entry.before} → {entry.after}<Metrics values={entry.metrics}/></p>
        {entry.rows?.map((row,n) => <div key={n}>
          <p>{row.id} · {reason(row.reason)}<Metrics values={row.metrics}/>
            {row.requested && <Resource item={row.requested} label="请求"/>}
            {row.actual && <Resource item={row.actual} label={entry.stage==='decision'?'解析目标':'实际素材'}/>}
          </p>
          {row.terms?.map((t,i)=><p key={i}>{t.field} · 分项 {number(t.score)}
            {t.blocked && ' · '+reason(t.blocked)}
            {row.metrics?.fixedWeight!=null && ' · 固定权重，不计入效用'}</p>)}
        </div>)}
      </article>)}
    </details>)}
  </details>
}
