import { useMemo, useState } from 'react'
import type { PartDesign } from '../../appearance/partBindings'
import { defaultShortcuts } from '../../pet/shortcutCatalog'
import { shortId, type Profile, type Snapshot } from '../../profiles/model'
import { failure } from '../LibraryEditor'
import { defaultDialogue, newId, type StudioEdit, type Work } from '../model'

function savedParts(pet: Profile | undefined, pack: string | null) {
  if (!pet?.enabled || !pack || pet.packId !== pack) return
  const design = pet.partDesigns?.[pack]
  return design?.packId === pack ? design : undefined
}

// Take only the installed look and its committed overlay. Editor drafts,
// services, grants, dialogue choices and the owner's other looks stay local.
export function workFromParts(pet: Profile, name = pet.name): Work | undefined {
  const design = savedParts(pet, pet.packId)
  if (!design) return
  return {
    id: newId(), name: name.trim(), appearance: pet.appearance, packId: design.packId,
    partDesign: structuredClone(design),
    ...(pet.modelSettings?.packId === design.packId && { modelSettings: structuredClone(pet.modelSettings) }),
    scale: 1, shortcuts: [...defaultShortcuts], dialogue: defaultDialogue(),
  }
}

export function partDesignSummary(design: PartDesign) {
  const { hotspots, replaceSpatial, interactions } = design
  const flat = hotspots === undefined ? '二维沿用原包' : '二维区域 ' + hotspots.length
  const spatial = replaceSpatial ? '三维区域 ' + (interactions.spatial?.length ?? 0) : '三维沿用原包'
  return [flat, spatial, '自定义规则 ' + (interactions.rules?.length ?? 0)].join(' · ')
}

interface SaveProps {
  editorRevision?: number
  pet: Profile
  edit: (change: StudioEdit) => Promise<Snapshot>
  disabled?: boolean
}

export function SavePartWork(props: SaveProps) {
  const { pet } = props
  if (!savedParts(pet, pet.packId)) return null
  return <SaveForm key={[pet.id, pet.packId, props.editorRevision ?? pet.revision].join('/')} {...props} />
}

function SaveForm({ pet, edit, disabled }: SaveProps) {
  const [name, rename] = useState(pet.name)
  const [busy, setBusy] = useState(false)
  const [status, report] = useState<{ text: string; error?: boolean }>()
  const title = name.trim()
  const blocked = disabled || busy || !title || [...title].length > 12
  async function save() {
    if (blocked) return
    const work = workFromParts(pet, title)
    if (!work) return
    setBusy(true)
    report(undefined)
    try {
      await edit({ type: 'save', work })
      report({ text: '已另存为“' + title + '”，可在精灵工作台的“我的作品”中打开。' })
    } catch (reason) {
      report({ text: failure(reason), error: true })
    } finally {
      setBusy(false)
    }
  }
  return <div className="fs-module">
    <p>另存当前形象和已保存的部位设计。新作品使用默认快捷动作和对话设置。</p>
    <label>部位作品名称<input value={name} disabled={busy} onChange={e => {
      rename(e.target.value)
      report(undefined)
    }} /></label>
    <button type="button" disabled={blocked} onClick={save}>{busy ? '正在另存…' : '另存为作品'}</button>
    {!title || [...title].length > 12 ? <p role="alert">请填写 1–12 个字符的作品名称。</p>
      : status && <p role={status.error ? 'alert' : 'status'}>{status.text}</p>}
  </div>
}

export function PartWorkEditor({ work, pet, patch }: {
  work: Work; pet?: Profile; patch: (value: Partial<Work>) => void
}) {
  if (!work.packId && !work.partDesign) return null
  const source = savedParts(pet, work.packId)
  const attached = work.partDesign
  return <div className="fs-module">
    <strong>作品部位设计</strong>
    {attached && (attached.packId === work.packId
      ? <p>{partDesignSummary(attached)}</p>
      : <p role="alert">作品已更换形象，请移除原部位设计或重新加入当前形象的设计。</p>)}
    {source && pet ? <>
      <p>复制 {pet.name} · {shortId(pet.id)} 已保存的部位设计。修改作品不会更改这只精灵。</p>
      <button type="button" onClick={() => patch({ partDesign: structuredClone(source) })}>
        {attached ? '替换作品中的部位设计' : '将部位设计加入作品'}</button>
    </> : <p>如需复制设计，请选择正在使用此形象且已保存部位互动的目标精灵。</p>}
    {attached && <button type="button" onClick={() => patch({ partDesign: undefined })}>从作品移除部位设计</button>}
  </div>
}

export function usePartWorkApply(work: Work, pet?: Profile) {
  // Never reuse a checked box after switching targets and switching back.
  const approval = useMemo(() => Symbol(), [work, pet?.id, pet?.revision, pet?.enabled])
  const [confirmed, confirm] = useState<symbol>()
  const design = work.partDesign
  if (!pet?.enabled || !design || design.packId !== work.packId) return { option: null, parts: undefined }
  const checked = confirmed === approval
  const existing = pet.partDesigns?.[design.packId]
  const option = <label className="fs-check">
    <input type="checkbox" checked={checked} onChange={e => confirm(e.target.checked ? approval : undefined)} />
    同时应用作品的部位互动 · {existing ? '替换本只在此形象已保存的部位设计' : '为本只保存此形象的部位设计'}（{partDesignSummary(design)}）
  </label>
  return { option, parts: checked ? true : undefined }
}
