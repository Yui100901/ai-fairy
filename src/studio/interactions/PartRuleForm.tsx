import type { PartEmotion, PartRule, PartStage } from '../../appearance/partBindings'
import { emotions, stages, type Feedback } from './partRuleOptions'

interface Props {
  row: PartRule
  options: Feedback
  update: (rule: PartRule) => void
  disabled?: boolean
}

function Items({ items, current }: { items: Map<string, string>; current?: string }) {
  return <>
    {current && !items.has(current) && <option disabled value={current}>不可用 · {current}</option>}
    {[...items].map(([id, name]) => <option key={id} value={id}>{name} · {id}</option>)}
  </>
}

const emotionOptions = Object.entries(emotions).map(([id, name]) => <option key={id} value={id}>{name}</option>)

export function PartRuleForm({ row, options, update, disabled }: Props) {
  function number(key: 'priority' | 'weight' | 'cooldownMs', label: string, min: number, max: number) {
    return <label>{label}<input aria-label={label} type="number" step={1} min={min} max={max}
      placeholder="默认" value={row[key] ?? ''} onChange={e => {
        const value = e.currentTarget.value
        update({ ...row, [key]: value === '' ? undefined : Number(value) })
      }} /></label>
  }
  return <fieldset className="pr-stack" disabled={disabled}>
    <legend>{row.disabled ? '禁用条件' : '设置反馈'}</legend>
    {!row.disabled && <>
      <div className="pr-fields">
        <label>反馈动作<select aria-label="反馈动作" value={row.action ?? ''}
          onChange={e => update({ ...row, action: e.target.value || undefined })}>
          <option value="">不指定动作</option>
          <Items items={options.moves} current={row.action} />
        </select></label>
        <label>反馈情绪<select aria-label="反馈情绪" value={row.emotion ?? ''}
          onChange={e => update({ ...row, emotion: e.target.value as PartEmotion || undefined })}>
          <option value="">沿用原情绪</option>
          {emotionOptions}
        </select></label>
      </div>
      <label>台词来源<select aria-label="台词来源" value={row.lineId ?? ''}
        onChange={e => update({ ...row, lineId: e.target.value || undefined, line: undefined })}>
        <option value="">自写短句或留空</option>
        <Items items={options.words} current={row.lineId} />
      </select></label>
      {!row.lineId && <label>自写短句 · {[...row.line ?? ''].length}/140
        <input aria-label="自写短句" value={row.line ?? ''}
          onChange={e => update({ ...row, line: e.target.value || undefined })} />
      </label>}
    </>}
    <details>
      <summary>触发条件与顺序</summary>
      <div className="pr-stack">
        <div className="pr-fields">
          <label>触摸阶段<select aria-label="触摸阶段" value={row.stage ?? ''}
            onChange={e => update({ ...row, stage: e.target.value as PartStage || undefined })}>
            <option value="">所有阶段</option>
            {Object.entries(stages).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </select></label>
          <label>当前情绪<select aria-label="当前情绪" value={row.whenEmotion ?? ''}
            onChange={e => update({ ...row, whenEmotion: e.target.value as PartEmotion || undefined })}>
            <option value="">不限情绪</option>
            {emotionOptions}
          </select></label>
        </div>
        <label className="pr-row"><input type="checkbox" checked={!!row.disabled}
          onChange={e => update({ ...row, disabled: e.target.checked || undefined })} />
          命中此条时禁用反馈
        </label>
        <div className="pr-fields">
          {number('priority', '优先级', 0, 255)}
          {number('weight', '权重', 1, 1000)}
          {number('cooldownMs', '冷却（毫秒）', 0, 3600000)}
        </div>
        <label>规则编号<input aria-label="规则编号" value={row.id} maxLength={64}
          onChange={e => update({ ...row, id: e.target.value })} /></label>
      </div>
    </details>
    {row.disabled && <small>该条只保留触发条件与顺序，应用后移除它的动作、台词和情绪。</small>}
  </fieldset>
}
