import { useEffect, useState } from 'react'
import { onCatalogChanged, patchBinding, queryCatalog, readBindings, type BindingLayer,
  type CatalogItem, type CatalogSnapshot, type SourceKind } from '../../appearance/catalog'
import { displayOrder, modelChoices } from '../../appearance/model3d'
import { resolveAction, type Plan } from '../../appearance/pack'
import { shortId, type Profile } from '../../profiles/model'
import { BindingEditor } from './BindingEditor'
import { authorApi } from './api'
import './actions.css'
import './instance.css'

interface Props {
  profile: Profile
  appearanceId: string
  changed: boolean
  lock: (busy: boolean) => void
  onDirty: (dirty: boolean) => void
}

interface Draft {
  item: CatalogItem
  revision: number
  profileRevision: number
  initial: BindingLayer
  layer: BindingLayer
  inherited: string
  result: string
}

const keyOf = (item: CatalogItem) => item.sourceId + '/' + item.actionId
const kinds: Record<SourceKind, string> = { builtin: '内置', pack: '角色包', studio: '工作台', library: '独立库' }
const describe = (reason: unknown) => typeof reason === 'string' ? reason :
  reason instanceof Error ? reason.message : '读取失败，请重新载入。'

function inheritance(layer: BindingLayer) {
  return layer == null ? '角色包或内置替代' : layer === 'skip' ? '作品跳过直接映射' : '作品映射'
}

async function load(profile: Profile, appearanceId: string, item: CatalogItem, revision: number): Promise<Draft> {
  const { actionId, sourceId } = item
  const [[layer, work], result] = await Promise.all([
    readBindings(profile.id, appearanceId, actionId, sourceId),
    resolveAction(appearanceId, actionId, { sourceId, petId: profile.id })
      .then(plan => resultLabel(plan, item, profile), () => '暂时无法读取已保存的播放方案'),
  ])
  return { item, revision, profileRevision: profile.revision, layer, initial: layer, inherited: inheritance(work), result }
}

export function resultLabel(plan: Plan, item: CatalogItem, profile: Profile) {
  const pack = profile.packId!
  const settings = profile.modelSettings ?? undefined
  if (settings?.packId === pack && settings.mode === '2d' && plan.requestedAction && !plan.candidates.length)
    return '当前二维模式无可用动作，使用静态预览或内置形象'
  const mode = displayOrder(plan, pack, settings)[0]
  const model = mode === '3d' && plan.model && plan.modelBinding
    ? modelChoices(plan.model, plan.modelBinding, settings) : undefined
  if (mode === '3d' && !model) return '无可用三维片段，保持静态姿态'
  if (mode !== '3d' && mode !== '2d') return '当前只能使用静态预览或内置形象'
  const actual = model?.action ?? plan.resolvedAction
  const description = model ? '三维片段 ' + model.clips.map(c => c.index).join('、') : '二维候选 ' + plan.candidates.length + ' 个'
  return (actual === item.actionId ? '直接播放 ' : '替代为 ') + actual + ' · ' + description
}

export function InstanceActions({ profile, appearanceId, changed, lock, onDirty }: Props) {
  const [open, show] = useState(false)
  const [generation, reload] = useState(0)
  const [index, setIndex] = useState<CatalogSnapshot>()
  const [selection, select] = useState('')
  const [draft, setDraft] = useState<Draft>()
  const [message, report] = useState('')
  const [error, fail] = useState('')
  const [revision, notify] = useState(0)
  const [busy, setBusy] = useState(false)
  const dirty = !!draft && JSON.stringify(draft.layer) !== JSON.stringify(draft.initial)
  const unavailable = !profile.enabled || profile.packId !== appearanceId
  const stale = !!draft && (revision > draft.revision || profile.revision !== draft.profileRevision)
  const items = index?.items.filter(row => row.kind === 'atom' && row.atom) ?? []
  const selected = items.find(row => keyOf(row) === selection) ?? items[0]

  useEffect(() => { onDirty(dirty) }, [onDirty, dirty])
  useEffect(() => () => onDirty(false), [onDirty])
  useEffect(() => {
    if (!open) return
    let active = true
    let stop: (() => void) | undefined
    const warn = (reason: unknown) => { if (active) fail(describe(reason)) }
    void onCatalogChanged(change => {
      if (active) notify(current => Math.max(current, change.revision))
    }).then(release => { if (active) stop = release; else release() }, warn)
    return () => { active = false; stop?.() }
  }, [open])
  useEffect(() => {
    if (!open) return
    let active = true
    fail('')
    setIndex(undefined)
    setDraft(undefined)
    void queryCatalog().then(snapshot => {
      if (active) setIndex(snapshot)
    }, error => { if (active) fail(describe(error)) })
    return () => { active = false }
  }, [open, generation])
  useEffect(() => {
    setDraft(undefined)
    if (!open || !selected || !index) return
    let active = true
    fail('')
    void load(profile, appearanceId, selected, index.revision).then(value => {
      if (active) setDraft(value)
    }, error => { if (active) fail(describe(error)) })
    return () => { active = false }
    // Preserve unsaved changes if another panel updates the profile. A stale
    // revision disables saving until the owner explicitly reloads the layer.
  }, [index, selected, open, appearanceId, profile.id])
  async function submit(compare = false) {
    if (busy || !dirty || !draft || changed || unavailable || (stale && !compare)) return
    setBusy(true)
    lock(true)
    report('')
    fail('')
    const { item, layer } = draft
    try {
      if (compare) {
        const latest = await queryCatalog()
        const target = latest.items.find(row => keyOf(row) === keyOf(item) && row.atom)
        if (!target) throw Error('原子或来源已下架。修改仍保留，请核对目录。')
        const value = await load(profile, appearanceId, target, latest.revision)
        if (JSON.stringify(value.layer) === JSON.stringify(layer)) {
          report('最新保存方案已与本次修改一致。')
          reload(n => n + 1)
          return
        }
        setDraft({ ...value, layer })
        report('已读取最新方案并保留本次修改。核对后可再次保存。')
        return
      }
      const revision = await patchBinding({
        petId: profile.id, appearanceId, sourceId: item.sourceId, actionId: item.actionId,
        profileRevision: draft.profileRevision, catalogRevision: draft.revision,
        change: layer == null ? { type: 'inherit' } : layer === 'skip' ? { type: 'skip' } :
          { type: 'replace', candidates: layer },
      })
      report('已为 ' + profile.name + ' · ' + shortId(profile.id) + ' 保存映射，目录修订 ' + revision + '。')
      reload(n => n + 1)
    } catch (error) {
      fail(describe(error))
    } finally {
      setBusy(false)
      lock(false)
    }
  }
  const reset = () => { report(''); reload(n => n + 1) }
  return <section className="pet-fields instance-actions">
    <h3>本只动作映射</h3>
    <p className="follow-note">只影响 {profile.name} · {shortId(profile.id)} 当前形象。单独保存，不改作者映射或其他精灵。</p>
    {unavailable ? <p role="alert">精灵或当前形象已更改，请重新打开设置核对。</p> :
      changed && <p className="follow-note">请先保存新形象再打开映射。切回原形象可继续编辑。</p>}
    <button type="button" aria-expanded={open} disabled={busy || dirty || changed || unavailable}
      onClick={() => { report(''); show(!open) }}>{open ? '收起本只映射' : '编辑本只映射'}</button>
    {open && <>
      <fieldset disabled={changed || busy || unavailable} onKeyDown={event => {
        if (event.key === 'Enter' && event.target instanceof HTMLInputElement) event.preventDefault()
      }}>
        {index && !selected && <p>目录中没有可编辑的原子动作。</p>}
        {selected && <label>目标原子<select value={keyOf(selected)} disabled={dirty} aria-label="目标原子"
          onChange={event => { report(''); select(event.target.value) }}>
          {items.map(row => <option key={keyOf(row)} value={keyOf(row)}>
            {row.name} · {kinds[row.sourceKind]} · {keyOf(row)}
          </option>)}
        </select></label>}
        {!error && !draft && (!index || !!selected) && <p role="status">正在核对目录与已保存映射…</p>}
        {draft && draft.item.atom && <>
          <p>已保存方案 · {draft.initial === null ? draft.inherited : draft.initial === 'skip' ? '本只跳过直接映射' : '本只覆盖'}
            {' · ' + draft.result}</p>
          {draft.item.reason && <p role="alert">{draft.item.reason}</p>}
          <BindingEditor api={authorApi} atom={draft.item.atom} packId={appearanceId}
            inherited={draft.inherited} layer={draft.layer}
            change={layer => { setDraft({ ...draft, layer }); report(''); fail('') }} />
          <button type="button" disabled={!dirty || stale || (!!draft.item.reason && draft.layer !== null)}
            onClick={() => void submit()}>保存本只映射</button>
          {dirty && (stale || error) && <button type="button" onClick={() => void submit(true)}>
            重新核对并保留修改
          </button>}
        </>}
      </fieldset>
      {message && <p role="status">{message}</p>}
      {error && <p role="alert">{error}</p>}
      {stale && !unavailable && <p role="alert">目录或档案已更新，请重新载入后检查映射。</p>}
      {(dirty || error || stale) && <button type="button" disabled={busy} onClick={reset}>
        {dirty ? '放弃本次映射修改' : '重新载入映射'}
      </button>}
    </>}
  </section>
}
