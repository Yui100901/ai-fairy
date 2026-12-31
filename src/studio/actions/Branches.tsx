import type { ActionId, CompositeAction, Segment } from '../../appearance/actionProtocol'
import { checkBranches } from '../../appearance/actionProtocol'
import { nextKey } from './builder'
import { NumberField, type Change } from './Fields'

export function exits(part: Segment) {
  const binding = part.choice?.receive
  const list = part.choice?.options.map(o => ({ target: o.target,
    label: '选择「' + o.label + '」' + (binding?.option === o.id ? '或点击 ' + binding.hotspot : '') })) ?? []
  for (const edge of part.next ?? []) {
    const [, kind, a, b, level] = edge.when?.split(':') ?? []
    const label = !edge.when ? '默认' : edge.when === 'near' ? '靠近' : kind === 'chance' ? '概率 ' + a + '%' :
      kind === 'bond' ? '角色 ' + (Number(a) + 1) + '、' + (Number(b) + 1) + (level === '6' ? ' 亲密' : ' 熟悉') : edge.when
    list.push({ target: edge.id, label })
  }
  return list
}

export function Branches({ group, part, change }: { group: CompositeAction; part: Segment; change: Change<Segment> }) {
  const slots = Array.from({ length: group.slots }, (_, n) => n)
  const roles = slots.map(i => <option key={i} value={i}>角色 {i + 1}</option>)
  const later = group.segments.filter(s => s.id !== part.id && s.startMs >= part.startMs + part.durationMs)
  const target = later[0]?.id ?? ''
  const destinations = <><option value="">选择后继段</option>
    {later.map(s => <option key={s.id} value={s.id}>{s.id}</option>)}</>
  const choice = part.choice
  const binding = choice?.receive
  const bodies = [...new Set(part.steps.flatMap(step => step.kind === 'body' && step.slot === 0 && step.action ? [step.action] : []))]
  const edges = part.next ?? []
  const problems: Parameters<typeof checkBranches>[4] = []
  checkBranches({ ...part }, group.segments, group.slots, part.id, problems)
  const add = (when: string) => change(p => { (p.next ??= []).push({ id: target, when }) })
  return <div className="as-card">
    <strong>剧情跳转图</strong>
    <ol>{group.segments.map(segment => <li key={segment.id}>
      <b>{segment.id}</b>　{exits(segment).map(x => x.label + ' → ' + (x.target || '未指定')).join(' ｜ ') || '结束'}
    </li>)}</ol>
    <p>回答优先。未回答时按条件顺序判断，最后走默认出口。等待包含在本段时长内。</p>
    <div className="fs-row">
      <label className="fs-check"><input type="checkbox" checked={!!choice}
        onChange={e => change(p => {
          if (e.target.checked) {
            p.choice = { version: 1, question: '要怎么做呢？', slot: part.steps.find(s => s.slot !== undefined)?.slot ?? 0,
              atMs: 0, durationMs: p.durationMs, options: [{ id: 'yes', label: '分享', target }] }
            if (!p.next?.some(e => !e.when)) (p.next ??= []).push({ id: target })
          } else delete p.choice
        })} />限时选择</label>
      <button type="button" disabled={!target} onClick={() => add('v1:chance:50')}>添加概率条件</button>
      <button type="button" disabled={!target || group.slots < 2} onClick={() => add('v1:bond:0:1:3')}>添加关系条件</button>
    </div>
    {choice && <>
      <div className="fs-fields">
        <label>提问者<select value={choice.slot} onChange={e => change(p => { p.choice!.slot = Number(e.target.value) })}>{roles}</select></label>
        <label>公开问题<input maxLength={96} value={choice.question} onChange={e => change(p => { p.choice!.question = e.target.value })} /></label>
        <NumberField label="提问起点（毫秒）" value={choice.atMs} change={v => change(p => { p.choice!.atMs = v })} />
        <NumberField label="回答时限（毫秒）" min={1} value={choice.durationMs} change={v => change(p => { p.choice!.durationMs = v })} />
      </div>
      {(group.slots === 1 || binding) && <label className="fs-check"><input type="checkbox" checked={!!binding}
        onChange={e => change(p => {
          if (!e.target.checked) delete p.choice!.receive
          else p.choice!.receive = { action: bodies[0] ?? 'core:idle', hotspot: 'star',
            option: choice.options[0]?.id ?? '', atMs: choice.atMs, durationMs: choice.durationMs }
        })} />点击道具签收</label>}
      {binding && <>
        <div className="fs-fields">
          <label>递物姿势<select value={binding.action} onChange={e => change(p => {
            p.choice!.receive!.action = e.target.value as ActionId
          })}>
            {!bodies.includes(binding.action) && <option value={binding.action}>缺少身体动作</option>}
            {bodies.map(action => <option key={action}>{action}</option>)}
          </select></label>
          <label>签收热区编号<input maxLength={64} value={binding.hotspot} onChange={e => change(p => {
            p.choice!.receive!.hotspot = e.target.value
          })} /></label>
          <label>签收选项<select value={binding.option} onChange={e => change(p => {
            p.choice!.receive!.option = e.target.value
          })}>
            {!choice.options.some(o => o.id === binding.option) && <option value={binding.option}>无效选项</option>}
            {choice.options.map((o, i) => <option key={i} value={o.id}>{o.label} · {o.id}</option>)}
          </select></label>
          <NumberField label="签收起点（毫秒）" value={binding.atMs} change={v => change(p => { p.choice!.receive!.atMs = v })} />
          <NumberField label="签收时长（毫秒）" min={1} value={binding.durationMs} change={v => change(p => { p.choice!.receive!.durationMs = v })} />
          <label>待机邀约热区（可选）<input maxLength={64} value={binding.idleHotspot ?? ''} onChange={e => change(p => {
            if (e.target.value) p.choice!.receive!.idleHotspot = e.target.value
            else delete p.choice!.receive!.idleHotspot
          })} /></label>
        </div>
        <p>使用角色包中允许道具互动的热区编号。签收时段从本段开始计算，未命中仍可点按钮。待机邀约需设为快捷动作并在该精灵的用户互动中开启。</p>
      </>}
      {choice.options.map((o, i) => <div key={i} className="fs-row">
        <label>选项编号<input value={o.id} maxLength={32} onChange={e => change(p => { p.choice!.options[i]!.id = e.target.value })} /></label>
        <label>按钮文字<input value={o.label} maxLength={24} onChange={e => change(p => { p.choice!.options[i]!.label = e.target.value })} /></label>
        <label>选项后继<select value={o.target} onChange={e => change(p => { p.choice!.options[i]!.target = e.target.value })}>{destinations}</select></label>
        <button type="button" disabled={choice.options.length < 2} onClick={() => change(p => p.choice!.options.splice(i, 1))}>移除选项</button>
      </div>)}
      <button type="button" disabled={choice.options.length >= 3} onClick={() => change(p => {
        p.choice!.options.push({ id: nextKey(p.choice!.options, 'answer'), label: '藏好', target })
      })}>添加选项</button>
    </>}
    {edges.map((edge, i) => {
      if (!edge.when?.startsWith('v1:')) return null
      const fields = edge.when.split(':')
      const set = (index: number, value: string) => change(p => {
        fields[index] = value
        p.next![i]!.when = fields.join(':')
      })
      return <div key={i} className="fs-row">
        {fields[1] === 'chance' ? <NumberField label="概率（%）" value={Number(fields[2])} min={1} max={100} change={v => set(2, String(v))} />
          : <>
            {[2, 3].map(j => <label key={j}>关系角色 {j - 1}<select value={fields[j]} onChange={e => set(j, e.target.value)}>{roles}</select></label>)}
            <label>关系至少<select value={fields[4]} onChange={e => set(4, e.target.value)}>
              <option value="3">熟悉</option><option value="6">亲密</option></select></label>
          </>}
        <label>条件后继<select value={edge.id} onChange={e => change(p => { p.next![i]!.id = e.target.value })}>{destinations}</select></label>
        <button type="button" disabled={i === 0} onClick={() => change(p => {
          const [item] = p.next!.splice(i, 1)
          p.next!.splice(i - 1, 0, item!)
        })}>上移条件</button>
        <button type="button" onClick={() => change(p => p.next!.splice(i, 1))}>移除条件</button>
      </div>
    })}
    {problems.map((d, i) => <p key={i} role="alert">{d.path} · {d.message}</p>)}
  </div>
}
