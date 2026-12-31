import { useEffect, useState, type ReactNode } from 'react'
import type { Profile, Snapshot } from '../profiles/model'
import { shortId } from '../profiles/model'
import { save, templateTarget, type PrivateProfile } from '../panels/chat/memory/api'
import type { Behavior, Persona, Rule } from '../wardrobe/Preview'
import type { Run } from './LineAudio'
import { actions, bookId, defaultDialogue, scenes, type Book, type Library, type Scene, type Studio, type StudioApi, type StudioEdit, type Work } from './model'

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

function Rules({ value, inherited, book, change, scope }: {
  scope?: readonly Scene[]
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
    {(!scope || scope.includes('idle')) && <div className="fs-row">
      <label className="fs-grow">行为空闲间隔（秒，0 关闭）<input aria-label="行为空闲间隔" type="number" min="0" max="3600"
        value={value.idleSeconds ?? ''} placeholder={'继承 ' + (inherited?.idleSeconds ?? 90)}
        onChange={e => change({ ...value, idleSeconds: e.target.value === '' ? undefined : e.target.valueAsNumber })} /></label>
      <button type="button" onClick={() => change({ ...value, idleSeconds: undefined })}>继承间隔</button>
    </div>}
    {(scope ?? Object.keys(scenes) as Scene[]).map(scene => {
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
          <button type="button" onClick={() => update(scene)}>重置本场景</button>
        </div>
        <p>不指定候选时{base?.lineIds ? '继承 ' + base.lineIds.join('、') : '按场景选择台词'}。没有库也可单独播放动作。</p>
        {candidates.map(line => <label key={line.id} className="fs-check">
          <input type="checkbox" checked={chosen.includes(line.id)} onChange={e => {
            const ids = e.target.checked ? [...chosen, line.id] : chosen.filter(id => id !== line.id)
            update(scene, { lineIds: ids.length ? ids : undefined })
          }} />{line.text} · {line.id}</label>)}
        {missing.length > 0 && <p role="alert">失效候选 {missing.join('、')}</p>}
        {!!chosen.length && <button type="button" onClick={() => update(scene, { lineIds: undefined })}>清除候选限制</button>}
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
    <p>单只精灵的行为可在卡片「设置 → 互动 → 行为规则」中覆盖。未指定的字段沿用角色包和应用默认。仅编排本地事件。</p>
    {work.behavior ? <>
      <Rules value={work.behavior} book={book} change={behavior => patch({ behavior })} />
      <button onClick={() => patch({ behavior: undefined })}>移除行为预设</button>
    </> : <button onClick={() => patch({ behavior: {} })}>添加行为预设</button>}
  </>
}

export interface PetStudio {
  api: Pick<StudioApi, 'loadBook'>
  studio: Studio
  edit: (edit: StudioEdit) => Promise<Snapshot>
  presets?: Record<string, Behavior | undefined>
}

export function LocalRules({ pet, original, presets, studio, api, change, onError, scenes: scope, children }: Pick<PetStudio, 'api' | 'studio' | 'presets'> & {
  pet: Profile
  original: Profile
  scenes?: readonly Scene[]
  children?(book?: Library): ReactNode
  change: (behavior: Behavior) => void
  onError: (message: string) => void
}) {
  const library = bookId({ ...pet, dialogue: pet.dialogue ?? defaultDialogue() }, studio)
  const [loaded, setLoaded] = useState<{ id: string; book?: Library | null }>()
  const [attempt, retry] = useState(0)
  useEffect(() => {
    if (!library) return
    let live = true
    void api.loadBook(library).then(book => {
      if (live) setLoaded({ id: library, book })
    }, () => { if (live) setLoaded({ id: library }) })
    return () => { live = false }
  }, [api, library, attempt])

  // A pack switch can select a different library. Never offer candidates from the old one.
  const current = library && loaded?.id === library ? loaded : undefined
  const book = current?.book ?? undefined
  const problem = library && !current ? '正在读取台词…'
    : current && current.book === undefined ? '无法读取当前台词库。' : ''
  const dirty = JSON.stringify(pet.behavior ?? {}) !== JSON.stringify(original.behavior ?? {})
  const invalid = ruleError(pet.behavior, book)
  // Loading or unavailable libraries must not block unrelated edits or clearing an override.
  const blocked = dirty && invalid ? '请检查行为规则' : ''
  useEffect(() => { onError(blocked) }, [blocked, onError])
  const inherited = pet.packId ? presets?.[pet.packId] : undefined
  function reset(next?: Behavior) {
    if (!scope) return change(next ?? {})
    const result = { ...pet.behavior }
    const events = { ...result.events }
    for (const scene of scope) {
      const replacement = next?.events?.[scene]
      if (replacement) events[scene] = replacement
      else delete events[scene]
    }
    if (Object.keys(events).length) result.events = events
    else delete result.events
    if (scope.includes('idle')) {
      if (next?.idleSeconds !== undefined) result.idleSeconds = next.idleSeconds
      else delete result.idleSeconds
    }
    change(result)
  }
  return <section className="pet-fields pet-rules" aria-label="场景与台词">
    <div className="fs-row pet-rules-head">
      <h3>场景与台词{dirty && <small>未保存</small>}</h3>
      <div className="fs-row">
        {dirty && <button type="button" onClick={() => reset(original.behavior)}>{scope ? '还原本类草稿' : '还原行为草稿'}</button>}
        <button type="button" onClick={() => reset()}>{scope ? '本类恢复继承' : '全部恢复继承'}</button>
      </div>
    </div>
    <p>按场景选择响应、动作和台词。留空时沿用角色包或默认行为，点击底部「保存」生效。</p>
    {problem && <p role={current ? 'alert' : 'status'}>{problem}
      {current && <button type="button" onClick={() => { setLoaded(undefined); retry(n => n + 1) }}>重试读取台词</button>}
    </p>}
    {invalid && <p role="alert">{invalid}</p>}
    {children?.(book)}
    <Rules scope={scope} value={pet.behavior ?? {}} change={value => change(value ?? {})} book={book}
      inherited={{ idleSeconds: pet.dialogue?.idleSeconds ?? 90, ...inherited }} />
  </section>
}

export function PetGrant({ pet, edit, onBusy, saved }: Pick<PetStudio, 'edit'> & {
  pet: Profile
  onBusy: (busy: boolean) => void
  saved: (updated: Profile) => void
}) {
  const [notice, tell] = useState('')
  const [busy, lock] = useState(false)
  async function revoke() {
    if (busy || !pet.grant) return
    lock(true)
    onBusy(true)
    tell('')
    try {
      const result = await edit({ type: 'revoke', petId: pet.id, revision: pet.revision })
      const updated = result.pets.find(p => p.id === pet.id)
      if (!updated || updated.grant || updated.revision <= pet.revision) throw new Error()
      saved(updated)
      tell('已撤销自动联网授权。')
    } catch {
      tell('未能撤销授权，请重新打开设置并核对当前精灵。')
    } finally {
      lock(false)
      onBusy(false)
    }
  }

  if (!pet.grant) return notice ? <p role="status">{notice}</p> : null
  return <section className="pet-fields pet-grant">
    <h3>台词自动联网朗读</h3>
    <p>已授权互动和空闲时自动联网朗读指定台词库。撤销立即生效，手动朗读不受影响。</p>
    <button type="button" disabled={busy} onClick={() => void revoke()}>撤销当前授权</button>
    {notice && <p role="alert">{notice}</p>}
  </section>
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
