import { useEffect, useMemo, useReducer, useRef, useState } from 'react'
import type { PartDesign } from '../../appearance/partBindings'
import type { Profile, Snapshot } from '../../profiles/model'
import type { Pack } from '../../wardrobe/Preview'
import { SpatialEditor, type SpatialVision } from '../spatial/SpatialEditor'
import { PartVision, type VisionCandidate } from '../vision/PartVision'
import { changeSheet, draftError, sheet, updateFlat, updateSpatial, updateTable, type Sheet } from './designDraft'
import { InstalledFrames } from './InstalledFrames'
import { adoptVision, type InstalledFrame } from './installedVision'
import { PartRehearsal } from './PartRehearsal'
import { PartRules } from './PartRules'
import { SavePartWork } from './PartWork'
import { ReusePartRules } from './ReusePartRules'
import { partCatalog, type Choice } from './partRuleOptions'
import './partStudio.css'

export interface PartStudioProps {
  pet: Profile
  pack: Pack
  chat: Snapshot['chat']
  lines?: readonly Choice[]
  edit?: (change: import('../model').StudioEdit) => Promise<Snapshot>
  packNames?: ReadonlyMap<string, string>
  disabled?: boolean
  editorRevision?: number
  onReusing?: (pending: boolean) => void
  onDirty?: (dirty: boolean) => void
  onSave: (design: PartDesign | null) => Promise<void>
}

export function PartStudio(props: PartStudioProps) {
  const { pet, pack } = props
  if (pet.packId !== pack.packId || !pet.enabled) return <p role="alert">当前精灵或形象已更换，请重新选择。</p>
  return <Editor key={JSON.stringify([pet.id, props.editorRevision ?? pet.revision, pack.packId, pack.modelRevision])} {...props} />
}

function Editor({ pet, pack, chat, lines, disabled, onSave, onDirty, edit, packNames,
  editorRevision = pet.revision, onReusing }: PartStudioProps) {
  const { packId, model } = pack
  const [saved, remember] = useState(() => sheet(pack, pet.partDesigns?.[packId] ?? null))
  const [history, change] = useReducer(changeSheet, { past: [], present: saved, future: [], version: 0 })
  const { present, version } = history
  const { flat, spatial, design, suggestions } = present
  const [saving, wait] = useState(false)
  const active = useRef(false)
  const [pendingRule, setRule] = useState(false)
  const [pendingReuse, setReuse] = useState(false)
  const [pendingZone, setZone] = useState(false)
  const [frames, capture] = useState<InstalledFrame[]>([])
  const [session, setSession] = useState<SpatialVision>()
  const [notice, tell] = useState('')
  const [problem, warn] = useState('')
  const [selected, select] = useState<string>()
  const hasFlat = !model || pack.kinds.length > 0
  const [dimension, view] = useState<'2d' | '3d'>(() =>
    model && (!hasFlat || pet.modelSettings?.mode === '3d') ? '3d' : '2d')
  const locked = saving || !!disabled
  const pending = pendingRule || pendingZone || pendingReuse
  const awaiting = suggestions.length > 0
  const dirty = present.design !== saved.design || pending || awaiting
  const problemDraft = draftError(present)
  const parts = useMemo(() => partCatalog(pack.interactions ?? {}, design?.interactions ?? {}), [pack, design])
  const options = useMemo(() => [...parts.values()], [parts])
  const spatialIds = useMemo(() => spatial.map(z => z.id), [spatial])
  const marked = [...Object.values(flat.parts), ...spatial.map(z => z.partId)]
  const locks = new Set(spatial.filter(z => design?.notes?.[z.id]?.locked).map(z => z.id))
  const actions = (pack.interactionActions ?? []).map(id => ({ id, name: id }))

  useEffect(() => { onDirty?.(dirty) }, [dirty, onDirty])
  useEffect(() => { warn('') }, [pet.revision])

  function apply(next: Sheet | 'undo' | 'redo', message = '') {
    if (active.current || disabled) return
    change(next)
    select(undefined)
    tell(message)
    warn('')
  }
  function accept(items: VisionCandidate[]) {
    if (locked || pending) return
    const result = adoptVision(flat, items, frames, spatialIds)
    const message = '已采纳 ' + result.applied + ' 处，跳过 ' + result.skipped + ' 处。保留原有标注。'
    if (result.applied) apply(updateFlat(present, packId, result.draft, result.suggestions), message)
    else tell(message)
  }
  async function save() {
    if (active.current || locked || pending || awaiting || !dirty || problemDraft) return
    active.current = true
    wait(true)
    tell('')
    warn('')
    try {
      await onSave(design)
      remember(present)
      tell(design ? '已保存本只设置。' : '已恢复作者设置。')
    } catch (error) {
      warn(typeof error === 'string' ? error : error instanceof Error ? error.message : '保存失败，草稿已保留。')
    } finally {
      active.current = false
      wait(false)
    }
  }

  const index = flat.zones.findIndex(z => z.id === selected)
  const zone = dimension === '2d' ? flat.zones[index] : spatial.find(z => z.id === selected)
  const hit = zone && {
    id: zone.id,
    partId: 'partId' in zone ? zone.partId : flat.notes[index]?.partId ?? zone.base,
    note: 'partId' in zone ? design?.notes?.[zone.id] : flat.notes[index],
    geometry: ('target' in zone ? zone.target : zone.shape === 'rect' ? '矩形' : '椭圆') + ' · 优先级 ' + zone.priority,
  }

  return <section className="part-studio" aria-label="部位互动编辑器">
    <div className="part-controls">
      <div className="part-tools">
        <strong>{dirty ? '草稿未保存' : design ? '本只设置' : '跟随作者'}</strong>
        <span>二维 {flat.zones.length} · 三维 {spatial.length}</span>
        <button type="button" disabled={locked || pending || !history.past.length}
          onClick={() => apply('undo')}>撤销</button>
        <button type="button" disabled={locked || pending || !history.future.length}
          onClick={() => apply('redo')}>重做</button>
        <button type="button" disabled={locked || pending || !design}
          onClick={() => apply(sheet(pack, null), '已恢复作者原稿，保存后清除本只覆盖。仍可撤销。')}>恢复作者设置</button>
        <button type="button" disabled={locked || pending || !dirty} onClick={() =>
          apply(saved, '已回到上次保存的设置。')}>放弃草稿</button>
        <button type="button" className="part-save" disabled={locked || pending || awaiting || !dirty || !!problemDraft}
          onClick={() => void save()}>{saving ? '正在保存…' : '保存部位互动'}</button>
      </div>
      {pending && <span role="status">请先应用或放弃正在编辑的{pendingZone ? '三维绑定' : '规则或部位'}。</span>}
      {!pending && awaiting && <span role="status">请先复核或放弃 {suggestions.length} 条待选反馈建议。</span>}
      {notice && <span role="status">{notice}</span>}
      {(problemDraft || problem) && <span role="alert">{problemDraft || problem}</span>}
    </div>
    {hasFlat && model && <div className="part-tools" role="group" aria-label="选择标定画面">
      {(['2d', '3d'] as const).map(mode => <button type="button" key={mode} aria-pressed={dimension === mode}
        disabled={locked || pending} onClick={() => {
          if (dimension === mode) return
          select(undefined)
          capture([])
          setSession(undefined)
          view(mode)
        }}>{mode === '2d' ? '二维热区' : '三维骨骼'}</button>)}
    </div>}
    <fieldset className="part-board" disabled={locked || pendingRule || pendingReuse}>
      <legend>{dimension === '2d' ? '二维热区' : '三维骨骼与网格'}</legend>
      {dimension === '2d' ?
        <InstalledFrames {...flat} pack={pack} petId={pet.id} revision={editorRevision}
          reservedIds={spatialIds} partOptions={options} onFrames={capture} onHit={z => select(z?.id)}
          onChange={(zones, parts, notes) => apply(updateFlat(present, packId, { zones, parts, notes }))} />
        : model && pack.modelRevision ? <SpatialEditor model={model} packId={packId} revision={pack.modelRevision}
          visionOwner={pet.id} visionRevision={version} onVisionChange={setSession} zones={spatial}
          partOptions={options} reservedIds={flat.zones.map(z => z.id)} disabled={locked || pendingRule || pendingReuse}
          onPendingChange={setZone} onHit={z => select(z?.id)}
          onChange={zones => apply(updateSpatial(present, packId, zones))}
          annotations={{
            locks,
            lock: (id, locked) => apply(updateSpatial(present, packId, spatial, id, { locked })),
            commit: (zones, id, source) => apply(updateSpatial(present, packId, zones, id, { source })),
          }} />
        : <p role="alert">缺少模型版本，请重新选择形象。</p>}
    </fieldset>
    <PartRehearsal pet={pet} design={design} parts={parts} dimension={dimension} hit={hit}
      disabled={locked || pending || !!problemDraft} />
    {!locked && !pending && !problemDraft && (dimension === '2d'
      ? <PartVision pet={pet} chat={chat} revision={version} frames={frames}
        partName={id => parts.get(id)?.name} onApply={accept} />
      : session && <PartVision {...session} pet={pet} chat={chat} partName={id => parts.get(id)?.name} />)}
    <PartRules value={design?.interactions ?? {}} author={pack.interactions}
      disabled={locked || pendingZone || pendingReuse || !!problemDraft} onPendingChange={setRule}
      suggestions={{ items: suggestions, resolve: (item, table) => {
        const next = table ? updateTable(present, packId, table) : present
        apply({ ...next, suggestions: suggestions.filter(s => s !== item) },
          table ? '已将建议追加到规则草稿，保存后生效。' : '已放弃建议，保留对应热区。')
      } }}
      onChange={table => apply(updateTable(present, packId, table))}
      actions={actions} lines={lines} partIds={marked} />
    <ReusePartRules pet={pet} pack={pack} value={design?.interactions ?? {}} packNames={packNames}
      actions={actions} lines={lines} partIds={marked} onPendingChange={value => { setReuse(value); onReusing?.(value) }}
      disabled={locked || pendingRule || pendingZone || !!problemDraft}
      onChange={table => apply(updateTable(present, packId, table), '已把本组规则加入草稿，确认后请保存。')} />
    {edit && <SavePartWork pet={pet} editorRevision={editorRevision} edit={edit} disabled={dirty || locked} />}
  </section>
}
