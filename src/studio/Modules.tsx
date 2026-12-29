import { useEffect, useState } from 'react'
import type { Profile, Patch } from '../profiles/model'
import { shortId } from '../profiles/model'
import { save, templateTarget, type PrivateProfile } from '../panels/chat/memory/api'
import type { Behavior, Persona, Rule } from '../wardrobe/Preview'
import type { Run } from './LineAudio'
import { actions, bookId, defaultDialogue, scenes, type Book, type Scene, type Studio, type StudioApi, type Work } from './model'

const fields = {
  address: ['称呼', 64], relationship: ['关系', 128], personality: ['性格', 500],
  style: ['风格', 500], boundaries: ['边界', 500], instructions: ['指令', 1000], examples: ['对话示例', 1000],
} as const
type Field = keyof typeof fields
const keys = Object.keys(fields) as Field[]

export function ruleError(value?: Behavior, book?: Book) {
  const seconds = value?.idleSeconds
  if (seconds != null && (!Number.isInteger(seconds) || (seconds !== 0 && (seconds < 10 || seconds > 3600))))
    return '行为空闲间隔须为 0 或 10–3600 秒。'
  const problems = []
  for (const scene of Object.keys(scenes) as Scene[]) {
    const rule = value?.events?.[scene]
    const wait = rule?.cooldown
    if (wait != null && (!Number.isInteger(wait) || wait < 0 || wait > 3600))
      return scenes[scene] + '冷却须为 0–3600 秒。'
    for (const id of rule?.lineIds ?? [])
      if (!book?.lines.some(line => line.id === id && line.scene === scene))
        problems.push(scenes[scene] + ' / ' + id)
  }
  return problems.length ? '请更换台词库或移除失效候选 ' + problems.join('、') : ''
}

export function moduleError(work: Work, book?: Book) {
  if (work.persona && !keys.some(key => work.persona?.[key]?.trim())) return '请填写至少一项公开人设或移除模板。'
  for (const key of keys) {
    const text = work.persona?.[key]
    if (text != null && (!text.trim() || [...text].length > fields[key][1])) return '请检查公开人设的' + fields[key][0] + '。'
  }
  return ruleError(work.behavior, book)
}

function Rules({ value, inherited, book, change }: {
  value: Behavior; inherited?: Behavior; book?: Book; change: (value?: Behavior) => void
}) {
  function update(scene: Scene, patch?: Rule) {
    const events = { ...value.events }
    const rule = Object.fromEntries(Object.entries(patch ? { ...events[scene], ...patch } : {})
      .filter(([, field]) => field !== undefined))
    if (Object.keys(rule).length) events[scene] = rule
    else delete events[scene]
    change({ ...value, events: Object.keys(events).length ? events : undefined })
  }
  return <>
    <div className="fs-row">
      <label className="fs-grow">行为空闲间隔（秒，0 关闭）<input aria-label="行为空闲间隔" type="number" min="0" max="3600"
        value={value.idleSeconds ?? ''} placeholder={'继承 ' + (inherited?.idleSeconds ?? 90)}
        onChange={e => change({ ...value, idleSeconds: e.target.value === '' ? undefined : e.target.valueAsNumber })} /></label>
      <button onClick={() => change({ ...value, idleSeconds: undefined })}>继承间隔</button>
    </div>
    {(Object.keys(scenes) as Scene[]).map(scene => {
      const rule = value.events?.[scene]
      const base = inherited?.events?.[scene]
      const chosen = rule?.lineIds ?? []
      const candidates = book?.lines.filter(line => line.scene === scene) ?? []
      const missing = chosen.filter(id => !candidates.some(line => line.id === id))
      return <details className="fs-rule" key={scene}>
        <summary>{scenes[scene]} · {rule ? '已设置' : base ? '沿用包内预设' : '应用默认'}
          {rule?.action && ' · ' + actions[rule.action]} {missing.length > 0 && ' · 有失效台词'}</summary>
        <div className="fs-fields">
          <label>响应<select aria-label={scenes[scene] + '响应'} value={String(rule?.enabled ?? '')}
            onChange={e => update(scene, { enabled: e.target.value === '' ? undefined : e.target.value === 'true' })}>
            <option value="">继承（{base?.enabled === false ? '关闭' : '开启'}）</option>
            <option value="true">开启</option><option value="false">关闭</option>
          </select></label>
          <label>动作<select aria-label={scenes[scene] + '动作'} value={rule?.action ?? ''}
            onChange={e => update(scene, { action: e.target.value || undefined })}>
            <option value="">继承{base?.action && ' · ' + actions[base.action]}</option>
            {Object.entries(actions).map(([id, label]) => <option value={id} key={id}>{label}</option>)}
          </select></label>
          <label>冷却秒数<input type="number" min="0" max="3600" aria-label={scenes[scene] + '冷却'}
            placeholder={'继承 ' + (base?.cooldown ?? 0)} value={rule?.cooldown ?? ''}
            onChange={e => update(scene, { cooldown: e.target.value === '' ? undefined : e.target.valueAsNumber })} /></label>
          <button onClick={() => update(scene)}>重置本场景</button>
        </div>
        <p>不指定候选时{base?.lineIds ? '继承 ' + base.lineIds.join('、') : '按场景选择台词'}。没有库也可单独播放动作。</p>
        {candidates.map(line => <label key={line.id} className="fs-check">
          <input type="checkbox" checked={chosen.includes(line.id)} onChange={e => {
            const ids = e.target.checked ? [...chosen, line.id] : chosen.filter(id => id !== line.id)
            update(scene, { lineIds: ids.length ? ids : undefined })
          }} />{line.text} · {line.id}</label>)}
        {missing.length > 0 && <p role="alert">失效候选 {missing.join('、')}</p>}
        {!!chosen.length && <button onClick={() => update(scene, { lineIds: undefined })}>清除候选限制</button>}
      </details>
    })}
  </>
}

export function PublicEditor({ work, patch, book }: {
  work: Work; patch: (value: Partial<Work>) => void; book?: Book
}) {
  return <>
    <strong>公开人设</strong>
    <p>选择已安装形象时载入包内模板。此处编辑的是可分享副本，不能填写密钥或私人信息。未填字段在套用时保留原值。</p>
    {work.persona ? <>
      {keys.map(key => <label key={key}>{fields[key][0]} · 最多 {fields[key][1]} 字
        <textarea aria-label={'公开' + fields[key][0]} rows={key === 'examples' ? 4 : 2}
          value={work.persona?.[key] ?? ''} onChange={event => {
            const persona = { ...work.persona }
            if (event.target.value) persona[key] = event.target.value
            else delete persona[key]
            patch({ persona })
          }} /></label>)}
      <button onClick={() => patch({ persona: undefined })}>移除公开人设</button>
    </> : <button onClick={() => patch({ persona: {} })}>添加公开人设</button>}
    <strong>作品行为预设</strong>
    <p>单只精灵的覆盖优先，未设置的字段沿用角色包和应用默认。仅编排本地事件。</p>
    {work.behavior ? <>
      <Rules value={work.behavior} book={book} change={behavior => patch({ behavior })} />
      <button onClick={() => patch({ behavior: undefined })}>移除行为预设</button>
    </> : <button onClick={() => patch({ behavior: {} })}>添加行为预设</button>}
  </>
}

export type PatchPet = (id: string, revision: number, patch: Patch) => Promise<unknown>
export function LocalRules({ pet, inherited, studio, api, patch, run }: {
  pet: Profile; inherited?: Behavior; studio: Studio; api: StudioApi; patch: PatchPet; run: Run
}) {
  const [value, setValue] = useState(pet.behavior)
  const [book, setBook] = useState<Book | null>()
  const [error, setError] = useState(false)
  const library = bookId({ ...pet, dialogue: pet.dialogue ?? defaultDialogue() }, studio)
  useEffect(() => {
    let live = true
    if (!library) return
    void api.loadBook(library).then(data => { if (live) setBook(data) }, () => { if (live) setError(true) })
    return () => { live = false }
  }, [api, library])
  const problem = error ? '无法读取当前台词库。' : library && book === undefined ? '正在读取台词…' : ruleError(value, book ?? undefined)
  return <details className="fs-module">
    <summary>单独配置 {pet.name} · {shortId(pet.id)} 的行为</summary>
    <p>按这只精灵当前的形象与台词库配置。留空或重置后保存即可恢复继承，作品不会改变。</p>
    <Rules value={value ?? {}} change={setValue} book={book ?? undefined}
      inherited={{ idleSeconds: pet.dialogue?.idleSeconds ?? 90, ...inherited }} />
    {problem && <p className="fs-warning">{problem}</p>}
    <div className="fs-row">
      <button onClick={() => setValue(undefined)}>全部恢复继承</button>
      <button disabled={!!problem} onClick={() => run(async () => {
        await patch(pet.id, pet.revision, { behavior: value ?? {} })
        return '已更新这只精灵的行为。'
      })}>保存单宠行为</button>
    </div>
  </details>
}

export function ApplyPersona({ pet, persona, run }: { pet: Profile; persona: Persona; run: Run }) {
  const [preview, setPreview] = useState<PrivateProfile>()
  const [selected, setSelected] = useState<Field[]>([])
  function review(temporary: boolean) {
    run(async () => {
      const data = await templateTarget(pet.id, temporary)
      if (data.petId !== pet.id) throw Error('目标已变化，请重新选择')
      setPreview(data)
      setSelected([])
    })
  }
  return <div className="fs-module">
    <strong>单独套用人设 · {pet.name} · {shortId(pet.id)}</strong>
    <p>仅在点击预览后读取此宠的人设。确认时仅替换勾选项，保留其他字段和事实，结束原短期对话。不会发起推理。</p>
    {!preview ? <div className="fs-row"><button onClick={() => review(false)}>预览人设差异</button>
      <button onClick={() => review(true)}>仅本次使用并预览</button></div> : <>
      <p>{preview.sessionOnly ? '退出后丢弃本次人设' : '将保存到本机私库'}</p>
      {keys.filter(key => persona[key]).map(key => <label className="fs-check" key={key}>
        <input type="checkbox" checked={selected.includes(key)} onChange={e => setSelected(
          e.target.checked ? [...selected, key] : selected.filter(k => k !== key))} />
        {fields[key][0]} · {preview.persona[key] || '未填写'} → {persona[key]}</label>)}
      <div className="fs-row">
        <button onClick={() => setPreview(undefined)}>取消预览</button>
        <button disabled={!selected.length} onClick={() => run(async () => {
          const next = { ...preview.persona }
          for (const key of selected) next[key] = persona[key]!
          setPreview(undefined)
          await save(preview, { type: 'persona', persona: next }, true)
          return '已更新选中的人设字段。'
        })}>确认写入所选人设</button>
      </div>
    </>}
  </div>
}
