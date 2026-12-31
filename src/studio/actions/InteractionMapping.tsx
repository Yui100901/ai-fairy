import { useEffect, useState } from 'react'
import { patchBinding, readBindings, type BindingLayer } from '../../appearance/catalog'
import type { Profile } from '../../profiles/model'
import { failure } from '../LibraryEditor'
import type { AuthorApi, MediaList } from './api'
import { BindingEditor, candidate } from './BindingEditor'
import { matches, type Row } from './interactionReview'

interface Draft {
  base: BindingLayer
  layer: BindingLayer
  steps: BindingLayer[]
  revision: number
  profile: number
  inherited: string
}

interface Props {
  api: AuthorApi
  profile: Profile
  media: MediaList
  row: Row
  revision: number
  onSaved: (revision: number) => void
  onDirty: (value: boolean) => void
  onBusy: (value: boolean) => void
}

// Updates use exactly the per-instance patch used by the profile editor. A
// suggestion, an undo, and a rehearsal never write to disk by themselves.
export function InteractionMapping({ api, profile, media, row, revision, onSaved, onDirty, onBusy }: Props) {
  const [draft, set] = useState<Draft>()
  const [notice, report] = useState('')
  const [error, warn] = useState('')
  const [refresh, reload] = useState(0)
  const dirty = !!draft && JSON.stringify(draft.base) !== JSON.stringify(draft.layer)
  const stale = draft && (draft.revision !== revision || draft.profile !== profile.revision)
  const key = profile.packId!
  const suggestions = matches(media, row.atom)
  useEffect(() => { onDirty(dirty) }, [dirty, onDirty])
  useEffect(() => () => onDirty(false), [onDirty])
  useEffect(() => {
    if (dirty || !key) return
    let active = true
    set(undefined)
    warn('')
    void readBindings(profile.id, key, row.id, 'builtin').then(([base, work]) => {
      if (active) set({ base, layer: base, steps: [], profile: profile.revision, revision,
        inherited: work === null ? '角色包或内置替代' : work === 'skip' ? '作品已跳过' : '作品映射' })
    }, reason => { if (active) warn(failure(reason)) })
    return () => { active = false }
  }, [row.id, key, profile.id, profile.revision, revision, dirty, refresh])

  function change(layer: BindingLayer) {
    if (!draft) return
    set({ ...draft, layer, steps: [...draft.steps.slice(-19), draft.layer] })
    report('')
    warn('')
  }
  async function save() {
    if (!draft || stale || !dirty) return
    const { layer } = draft
    onBusy(true)
    warn('')
    try {
      const next = await patchBinding({
        petId: profile.id, appearanceId: key, sourceId: 'builtin', actionId: row.id,
        profileRevision: draft.profile, catalogRevision: draft.revision,
        change: layer === null ? { type: 'inherit' } : layer === 'skip' ? { type: 'skip' } :
          { type: 'replace', candidates: layer },
      })
      set(undefined)
      report('本只映射已保存，正在更新补画清单。')
      onSaved(next)
    } catch (error) { warn(row.id + ' · ' + failure(error)) }
    finally { onBusy(false) }
  }
  return <section className="as-card" aria-label="互动素材绑定">
    <strong>仅为这只精灵覆盖</strong>
    <p>可共用同一素材并分别裁剪。设为继承可恢复下层映射。个人覆盖不会写入原件或分享包。</p>
    {draft && <>
      {suggestions.map(option => <button type="button" key={option} onClick={() => change([{
        ...candidate(option, media, row.atom), mode: row.info?.mode ?? 'once',
      }])}>采用同名建议 · {option}</button>)}
      <BindingEditor api={api} atom={row.atom} packId={key} inherited={draft.inherited}
        layer={draft.layer} change={change} />
      {stale && <p role="alert">档案或目录有变动，请先核对已有修改，再放弃修改并重读。</p>}
      {dirty && <p>试演仍使用已保存的方案。确认当前步骤后可切换目标或动作。</p>}
      <div className="fs-row">
        <button type="button" disabled={!dirty || stale} className="fs-primary" onClick={save}>确认保存这一步</button>
        <button type="button" disabled={!draft.steps.length} onClick={() => {
          set({ ...draft, layer: draft.steps.at(-1)!, steps: draft.steps.slice(0, -1) })
          warn('')
        }}>撤销上次编辑</button>
      </div>
    </>}
    {notice && <p role="status">{notice}</p>}
    {error && <p role="alert">{error}</p>}
    {(error || dirty || stale) && <button type="button" onClick={() => {
      set(undefined)
      report('')
      reload(n => n + 1)
    }}>{dirty ? '放弃修改并重读' : '重新读取映射'}</button>}
  </section>
}
