import type { Plan, Rest } from './clock'

export function RestFields({ rest, minutes, solo, change }: {
  rest: Rest; minutes: number; solo?: string; change: (patch: Partial<Plan>) => void
}) {
  function update(patch: Partial<Rest>) {
    change({ rest: { ...rest, ...patch } })
  }
  return <>
    <label>休息间隔（分钟）<input type="number" min={1} max={1438} value={minutes}
      onChange={e => change({ minutes: Number(e.target.value) })} /></label>
    <fieldset>
      <legend>有效星期</legend>
      {[...'日一二三四五六'].map((day, i) => <label key={day}>
        <input type="checkbox" checked={rest.days.includes(i)}
          onChange={e => update({ days: e.target.checked ? [...rest.days, i].sort() : rest.days.filter(d => d !== i) })} />周{day}
      </label>)}
    </fieldset>
    <label>开始时间<input type="time" value={rest.start} onChange={e => update({ start: e.target.value })} /></label>
    <label>结束时间<input type="time" value={rest.end} onChange={e => update({ end: e.target.value })} /></label>
    <small>选择至少一天。每天的本地时段须长于一个间隔，结束时停止等待。启用、恢复或改期后满一个间隔才提醒。</small>
    <label><input type="checkbox" checked={rest.bubble} onChange={e => update({ bubble: e.target.checked })} />只显示气泡，不做动作</label>
    {!solo && <label><input type="checkbox" checked={rest.voice} onChange={e => update({ voice: e.target.checked })} />本机语音提示</label>}
    {rest.voice && <small>仅小屋可见、已有本机音色且允许朗读时提示「休息一下吧」。不朗读自定义台词。</small>}
  </>
}
