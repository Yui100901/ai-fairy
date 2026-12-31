import { useEffect, useState } from 'react'
import { actionNames, type Action } from '../appearance/actions'
import { extensions, currentValue, readGrants, useMetrics, type Permissions } from '../metrics/client'
import type { Profile } from '../profiles/model'
import { modes, type MonitorMetric, type MonitorRule, type MonitorView, type Preferences, type Presentation } from './rules'

const names: Record<MonitorMetric, string> = {
  ...extensions, cpu: 'CPU 总使用率', memory: '物理内存已用', diskUsed: '卷空间已用', download: '下载速率', upload: '上传速率',
}
const rate = (metric: MonitorMetric) => metric === 'upload' || metric === 'download'
function device(metric: MonitorMetric, grants?: Permissions) {
  if (metric === 'diskUsed') return grants?.volume
  if (metric === 'gpu' || metric === 'vram' || metric === 'diskBusy') return grants?.[metric]
  return 'machine'
}
function example(metric: MonitorMetric, grants?: Permissions): MonitorRule {
  const longer = metric === 'gpu' || metric === 'diskBusy'
  return {
    enabled: false, scope: device(metric, grants) ?? '',
    unit: rate(metric) ? 'MB/s' : '%', high: longer ? 95 : rate(metric) ? 20 : metric === 'memory' ? 85 : 90,
    low: longer ? 85 : rate(metric) ? 15 : metric === 'memory' ? 75 : 80,
    highSeconds: longer ? 60 : metric === 'diskUsed' ? 120 : 30, lowSeconds: 30, cooldown: 600, quiet: null,
    feedback: { mode: 'bubble', silent: rate(metric), voice: false },
  }
}

export function monitorLabel({ metric, rule, reason, high }: MonitorView) {
  return names[metric] + ' ≥ ' + rule.high + ' ' + rule.unit + ' 持续 ' + rule.highSeconds + ' 秒 · ' +
    (rule.enabled ? (high ? '高位 · ' : '') + reason : '已停用')
}

const time = (value: number) => [Math.floor(value / 60), value % 60].map(n => String(n).padStart(2, '0')).join(':')
const minutes = (value: string) => Number(value.slice(0, 2)) * 60 + Number(value.slice(3))

function Readout({ row }: { row: MonitorView }) {
  const sample = useMetrics([row.metric])[row.metric]
  const value = currentValue(sample)
  return <p>当前读数 · {value === undefined || row.rule.scope !== sample?.scope
    ? sample?.reason ?? '等待读数' : value.toFixed(1) + ' ' + sample.unit}</p>
}

export function MonitorRules({ prefs, pet, focus }: { prefs: Preferences; pet: Profile; focus?: string }) {
  const [metric, choose] = useState<MonitorMetric>(focus && Object.hasOwn(names, focus) ? focus as MonitorMetric : 'cpu')
  const [grants, set] = useState<Permissions>()
  const [error, fail] = useState(false)
  useEffect(() => {
    if (prefs.unavailable) return
    let live = true
    void readGrants().then(v => { if (live) set(v) }, () => { if (live) fail(true) })
    return () => { live = false }
  }, [prefs.unavailable])
  const row = prefs.monitors.find(r => r.id === pet.id && r.metric === metric)
  return <>
    <label>电脑指标<select value={metric} onChange={e => choose(e.target.value as MonitorMetric)}>
      {Object.entries(names).map(([id, label]) => <option value={id} key={id}>{label}</option>)}
    </select></label>
    <p>每只精灵每项指标可保留一条本机规则。另需在「通用设置 → 本机资源监控」授权。网速显示独立开关，速率回落仅表示读数变化。</p>
    {row && <p role="status">{monitorLabel(row)}</p>}
    {row?.rule.enabled && grants && device(metric, grants) === row.rule.scope && <Readout row={row} />}
    {error && <p role="alert">无法核对监控授权，请重试。</p>}
    {prefs.error && <p role="status">{prefs.error}</p>}
    <Editor key={JSON.stringify([pet.id, metric, row?.rule, grants?.revision])} metric={metric} row={row}
      grants={grants} disabled={prefs.failed || !grants} save={value => prefs.monitor(pet.id, metric, value)} />
  </>
}

function Editor({ metric, row, grants, disabled, save }: {
  metric: MonitorMetric; row?: MonitorView; grants?: Permissions; disabled: boolean; save: (rule: MonitorRule | null) => void
}) {
  const [draft, set] = useState(() => row?.rule ?? example(metric, grants))
  const change = (patch: Partial<MonitorRule>) => set({ ...draft, ...patch })
  const feedback = draft.feedback
  const express = (patch: Partial<Presentation>) => change({ feedback: { ...feedback, ...patch } })
  const quiet = draft.quiet
  const scope = device(metric, grants)
  const disk = metric === 'diskUsed'
  function number(key: 'high' | 'low' | 'highSeconds' | 'lowSeconds' | 'cooldown', label: string, threshold = false) {
    return <label>{label}<input type="number" min={threshold || key === 'cooldown' ? 0 : 1}
      max={threshold ? rate(metric) ? 1_000_000 : 100 : 86400} step={threshold ? 'any' : 1}
      value={Number.isFinite(draft[key]) ? draft[key] : ''}
      onChange={e => change({ [key]: e.target.valueAsNumber })} /></label>
  }
  function motion(key: 'trigger' | 'recovery', label: string) {
    return <label>{label}<select value={feedback[key] ?? ''} onChange={e => express({ [key]: e.target.value as Action || undefined })}>
      <option value="">默认短动作</option>
      {Object.entries(actionNames).map(([id, title]) => <option key={id} value={id}>{title}</option>)}
    </select></label>
  }
  const valid = !!draft.scope && draft.high > draft.low && draft.low >= 0 && draft.high <= (rate(metric) ? 1_000_000 : 100) &&
    [draft.highSeconds, draft.lowSeconds, draft.cooldown].every(v => Number.isInteger(v) && v >= 0 && v <= 86400) &&
    !!draft.highSeconds && !!draft.lowSeconds && (!quiet || quiet.from !== quiet.until)
  return <fieldset disabled={disabled} onKeyDown={e => { if (e.key === 'Enter' && e.target instanceof HTMLInputElement) e.preventDefault() }}>
    <legend>资源提醒 · {names[metric]}</legend>
    <div className="balance-choices">
      <label><input type="checkbox" checked={draft.enabled} onChange={e => change({ enabled: e.target.checked })} />启用这条提醒</label>
      {scope !== 'machine' && <label>{disk ? '本地卷' : '扩展设备'}<select value={draft.scope} onChange={e => change({ scope: e.target.value })}>
        {draft.scope !== scope && <option disabled value={draft.scope}>{draft.scope ? '原设备未授权' : '请先选择设备'}</option>}
        {scope && <option value={scope}>当前授权设备 · {scope.slice(0, 8)}</option>}
      </select></label>}
      {rate(metric) ? <label>速率单位<select value={draft.unit} onChange={e => change({ unit: e.target.value as MonitorRule['unit'] })}>
        <option>MB/s</option><option>MiB/s</option>
      </select></label> : <span>按百分比（%）</span>}
      {number('high', '触发值（含）', true)}{number('highSeconds', '持续超限（秒）')}
      {number('low', '恢复值（含）', true)}{number('lowSeconds', '持续恢复（秒）')}
      {number('cooldown', '再次超限冷却（秒）')}
      <label><input type="checkbox" checked={!!quiet} onChange={e => change({ quiet: e.target.checked ? { from: 1320, until: 480 } : null })} />安静时段</label>
      {quiet && (['from', 'until'] as const).map(key => <label key={key}>{key === 'from' ? '静默开始' : '静默结束'}
        <input type="time" value={time(quiet[key])} onChange={e => { if (e.target.value) change({ quiet: { ...quiet, [key]: minutes(e.target.value) } }) }} />
      </label>)}
      <label>超限表现<select value={feedback.mode} onChange={e => express({ mode: e.target.value as Presentation['mode'] })}>
        {Object.entries(modes).map(([key, title]) => <option key={key} value={key}>{title}</option>)}
      </select></label>
      {feedback.mode !== 'display' && <>
        <label><input type="checkbox" checked={feedback.silent} onChange={e => express({ silent: e.target.checked })} />恢复时静默</label>
        <label><input type="checkbox" checked={feedback.voice} onChange={e => express({ voice: e.target.checked })} />本机语音提示</label>
        {feedback.mode === 'motion' && <>{motion('trigger', '超限动作')}{!feedback.silent && motion('recovery', '回落动作')}</>}
      </>}
    </div>
    {!scope && <p>配置预览 · 请在「通用设置 → 本机资源监控」选择受支持的设备，未授权时不会触发正式提醒。</p>}
    {!valid && <p>请核对设备、时段与范围。恢复值须低于触发值，持续时间为 1–86400 秒。</p>}
    <p>保存后生效。只读模式可在此处查看读数。高负载时优先气泡，语音只在小屋可见且已允许本机音色时播报。</p>
    <button type="button" disabled={!valid} onClick={() => save(draft)}>保存资源规则</button>
    {row && <button type="button" onClick={() => save(null)}>删除资源规则</button>}
  </fieldset>
}
