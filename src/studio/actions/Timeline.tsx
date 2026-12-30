import { Branches } from './Branches'
import { useEffect, useState } from 'react'
import type { ActionId, ActionLibrary, CompositeAction, Segment, Step } from '../../appearance/actionProtocol'
import { nextKey } from './builder'
import { NumberField, type Change } from './Fields'

type Insert = ActionId | 'dialogue' | 'prop'
const dragKey = 'application/x-fairy-cue'
const owner = (n: number) => '角色 ' + (n + 1)
const propNames = { star: '星星', plane: '纸飞机', cookie: '饼干' }

function setLength(group: CompositeAction, index: number, value: number) {
  const chosen = group.segments[index]!
  const end = chosen.startMs + chosen.durationMs
  const delta = value - chosen.durationMs
  for (const part of group.segments) {
    if (part !== chosen && part.startMs >= end) part.startMs = Math.max(0, part.startMs + delta)
  }
  chosen.durationMs = value
}

function Branch({ part, parts, near, change }: {
  part: Segment; parts: Segment[]; near: boolean; change: Change<Segment>
}) {
  const when = near ? 'near' : undefined
  const selected = part.next?.find(n => n.when === when)?.id ?? ''
  return <label>{near ? '指针靠近时' : '默认下一段'}<select value={selected}
    onChange={event => change(next => {
      const id = event.target.value
      next.next = next.next?.filter(n => n.when !== when) ?? []
      if (id) next.next.push({ id, when })
    })}>
    <option value="">{near ? '沿用默认' : '结束'}</option>
    {parts.map((segment, i) => <option key={segment.id} value={segment.id}>第 {i + 1} 段 · {segment.id}</option>)}
  </select></label>
}

function StepEditor({ step, names, slots, library, change, remove }: {
  step: Step
  names: Map<string, string>
  slots: number[]
  library: ActionLibrary
  change: Change<Step>
  remove: () => void
}) {
  const body = step.kind === 'body'
  const prop = step.kind === 'prop'
  const markers = library.atoms.find(a => a.id === step.action)?.markers ?? []
  return <div className="as-card">
    <div className="fs-row"><strong className="fs-grow">编辑步骤 · {step.id}</strong>
      <button type="button" className="fs-danger" onClick={remove}>删除步骤</button></div>
    <div className="as-fields">
      <label>出场角色<select aria-label="出场角色" value={step.slot ?? ''} onChange={event => change(next => {
        if (event.target.value === '') delete next.slot
        else next.slot = Number(event.target.value)
      })}>
        {prop && <option value="">飞行中</option>}
        {step.slot != null && !slots.includes(step.slot) &&
          <option value={step.slot} disabled>{owner(step.slot)} · 请重新选择</option>}
        {!prop && step.slot == null && <option value="" disabled>请选择出场角色</option>}
        {slots.map(i => <option value={i} key={i}>{owner(i)}</option>)}
      </select></label>
      <NumberField label="起点（毫秒）" value={step.atMs} change={n => change(next => { next.atMs = n })} />
      <NumberField label="持续（毫秒）" value={step.durationMs} min={1} change={n => change(next => { next.durationMs = n })} />
    </div>
    {body && <div className="fs-fields">
      <label>身体动作<select aria-label="身体动作" value={step.action ?? ''} onChange={event => change(next => {
        next.action = event.target.value as ActionId
        delete next.marker
      })}>
        {!step.action && <option value="" disabled>请选择身体动作</option>}
        {step.action && !names.has(step.action) && <option value={step.action}>缺失 · {step.action}</option>}
        {[...names].map(([id, title]) => <option key={id} value={id}>{title}</option>)}
      </select></label>
      <label>要求接点<select aria-label="要求接点" value={step.marker ?? ''} onChange={event => change(next => {
        if (event.target.value) next.marker = event.target.value
        else delete next.marker
      })}>
        <option value="">不要求</option>
        {markers.map(m => <option value={m.id} key={m.id}>{m.id} · {m.atMs} ms</option>)}
        {step.marker && !markers.some(m => m.id === step.marker) &&
          <option value={step.marker}>{step.marker} · 需复核</option>}
      </select></label>
    </div>}
    {prop && <div className="fs-fields">
      <label>道具样式<select value={step.prop ?? 'star'} onChange={event => change(next => {
        next.prop = event.target.value as Step['prop']
      })}>{Object.entries(propNames).map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select></label>
      <label>飞行路线<select value={step.route ?? 'arc'} onChange={event => change(next => {
        next.route = event.target.value as Step['route']
      })}><option value="arc">弧线</option><option value="line">直线</option></select></label>
    </div>}
    {step.kind === 'dialogue' && <label>对白文字<input value={step.text ?? ''} maxLength={180}
      onChange={event => change(next => { next.text = event.target.value })} /></label>}
    <label className="fs-check"><input type="checkbox" checked={!!step.optional}
      onChange={event => change(next => { next.optional = event.target.checked })} />缺少能力时可跳过此步骤</label>
  </div>
}

export function Timeline({ group, library, change, issue }: {
  group: CompositeAction; library: ActionLibrary; change: Change<CompositeAction>
  issue?: { segment?: string; step?: string }
}) {
  const [segmentId, selectSegment] = useState(group.segments[0]?.id)
  const [stepId, selectStep] = useState('')
  useEffect(() => {
    if (issue?.segment) {
      selectSegment(issue.segment)
      if (issue.step) selectStep(issue.step)
    }
  }, [issue])
  const [role, setRole] = useState(0)
  const part = group.segments.find(s => s.id === segmentId) ?? group.segments[0]
  const selected = part?.steps.find(s => s.id === stepId)
  const names = new Map<string, string>(library.atoms.map(a => [a.id, a.name]))
  for (const dep of library.dependencies ?? []) for (const id of dep.actions) names.set(id, id)
  const slots = Array.from({ length: Math.min(group.slots, 3) }, (_, n) => n)
  const update: Change<Segment> = edit => part && change(next => edit(next.segments[group.segments.indexOf(part)]!))

  function createPart() {
    const id = nextKey(group.segments, 'part')
    const start = part ? part.startMs + part.durationMs : 0
    change(next => {
      const parent = next.segments.find(s => s.id === part?.id)
      if (parent) {
        const routes = parent.next ??= []
        if (!routes.some(e => !e.when)) routes.push({ id })
        else if (!routes.some(e => e.when === 'near')) routes.push({ id, when: 'near' })
      }
      next.segments.push({ id, startMs: start, durationMs: 1200, steps: [] })
    })
    selectSegment(id)
    selectStep('')
  }
  function add(value: Insert, slot = role) {
    if (!part || part.steps.length >= 64 || !slots.includes(slot)) return
    const kind = value === 'prop' || value === 'dialogue' ? value : 'body'
    if (kind === 'body' && !names.has(value)) return
    const id = nextKey(part.steps, kind)
    const end = Math.max(0, ...part.steps.filter(s => s.kind === kind && (kind === 'prop' || slot === s.slot))
      .map(s => s.atMs + s.durationMs))
    const duration = library.atoms.find(a => a.id === value)?.durationMs ?? 1000
    const step: Step = { id, kind, slot, atMs: end, durationMs: duration }
    if (kind === 'body') step.action = value as ActionId
    if (kind === 'dialogue') step.text = '一起玩吧！'
    if (kind === 'prop') { step.prop = 'star'; step.route = 'arc' }
    change(next => {
      const index = group.segments.indexOf(part)
      next.segments[index]!.steps.push(step)
      if (end + duration > part.durationMs) setLength(next, index, end + duration)
    })
    selectStep(id)
  }
  function label(step: Step) {
    if (step.action) return names.get(step.action) ?? step.action
    if (step.kind === 'prop') return propNames[step.prop ?? 'star']
    return step.text || (step.kind === 'dialogue' ? '对白' : step.kind)
  }
  return <section className="as-timeline">
    <div className="fs-row"><label className="fs-grow">角色人数<select value={group.slots}
      onChange={event => {
        const n = Number(event.target.value)
        setRole(0)
        change(next => { next.slots = n; if (n > 1) next.entries = next.entries.filter(e => e === 'demo') })
      }}>{[1, 2, 3].map(n => <option value={n} key={n}>{n} 只</option>)}</select></label>
      <button type="button" onClick={createPart} disabled={group.segments.length >= 16}>添加分段</button>
      <button type="button" disabled={!part || group.segments.length === 1} onClick={() => change(next => {
        next.segments = next.segments.filter(s => s.id !== part?.id)
        for (const s of next.segments) s.next = s.next?.filter(e => e.id !== part?.id)
      })}>删除分段</button>
    </div>
    <nav className="fs-row" aria-label="选择分段">
      {group.segments.map((s, i) => <button type="button" key={s.id} aria-pressed={part === s}
        onClick={() => { selectSegment(s.id); selectStep('') }}>第 {i + 1} 段 · {s.id}</button>)}
    </nav>
    {part && <>
      <div className="fs-fields">
        <NumberField label="分段起点（毫秒）" value={part.startMs} change={n => update(next => { next.startMs = n })} />
        <NumberField label="分段时长（毫秒）" min={1} value={part.durationMs}
          change={n => change(next => setLength(next, group.segments.indexOf(part), n))} />
        <Branch parts={group.segments} part={part} near={false} change={update} />
        <Branch parts={group.segments} part={part} near={true} change={update} />
      </div>
      <Branches group={group} part={part} change={update} />
      <div className="as-board">
        <div className="fs-row">
          <label>插入到<select value={role} onChange={event => setRole(Number(event.target.value))}>
            {slots.map(i => <option value={i} key={i}>{owner(i)}</option>)}
          </select></label>
          <div className="as-palette fs-grow">
            {[...names, ['prop', '道具'], ['dialogue', '对白']].map(([key, text]) =>
              <button type="button" key={key} draggable disabled={part.steps.length >= 64}
                onDragStart={event => event.dataTransfer.setData(dragKey, key!)}
                onClick={() => add(key as Insert)}>＋{text}</button>)}
          </div>
        </div>
        <p>选择角色后点按上方项目，或将项目拖到角色轨道。选中步骤可输入精确时间。</p>
        <div className="as-ruler"><span>0 ms</span><span>{part.durationMs} ms</span></div>
        {[...slots, -1].map(slot => <div key={slot} className="as-track"
          onDragOver={event => { if (slot >= 0) event.preventDefault() }}
          onDrop={event => { event.preventDefault(); add(event.dataTransfer.getData(dragKey) as Insert, slot) }}>
          <b>{slot < 0 ? '道具' : owner(slot)}</b>
          <div className="as-lanes">
            {(slot < 0 ? ['prop'] : ['body', 'dialogue', 'other']).map(lane => {
              const cues = part.steps.filter(s => (lane === 'prop' ? s.kind === 'prop' :
                s.slot === slot && (lane === 'other' ? !['body', 'dialogue', 'prop'].includes(s.kind) : s.kind === lane)))
              if (!cues.length && lane !== 'body' && lane !== 'prop') return null
              return <div className={'as-lane ' + lane} key={lane}>
                {cues.map(cue => <button type="button" key={cue.id} aria-pressed={selected === cue}
                  aria-label={(slot < 0 ? '道具' : owner(slot)) + ' · ' + label(cue) + ' · ' + cue.atMs + ' 毫秒'}
                  style={{ left: Math.min(94, 100 * cue.atMs / Math.max(1, part.durationMs)) + '%',
                    width: Math.max(6, 100 * cue.durationMs / Math.max(1, part.durationMs)) + '%' }}
                  onClick={() => selectStep(cue.id)}>{label(cue)}</button>)}
              </div>
            })}
          </div>
        </div>)}
      </div>
      <label>定位步骤<select value={selected?.id ?? ''} onChange={event => selectStep(event.target.value)}>
        <option value="">选择一个步骤</option>
        {part.steps.map(s => <option value={s.id} key={s.id}>{s.atMs} ms · {label(s)} · {s.id}</option>)}
      </select></label>
      {selected && <StepEditor step={selected} library={library} names={names} slots={slots}
        change={edit => update(next => edit(next.steps[part.steps.indexOf(selected)]!))}
        remove={() => { update(next => { next.steps = next.steps.filter(s => s.id !== selected.id) }); selectStep('') }} />}
    </>}
  </section>
}
