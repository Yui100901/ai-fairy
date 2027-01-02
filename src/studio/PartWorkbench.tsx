import { useEffect, useState } from 'react'
import type { PartDesign } from '../appearance/partBindings'
import { shortId, type Profile, type Snapshot } from '../profiles/model'
import { AffinitySettings } from './affinity/AffinitySettings'
import { PartStudio } from './interactions/PartStudio'
import { PartDesignManager } from './interactions/PartDesignManager'
import type { Shelf } from './LibraryEditor'
import { bookId, defaultDialogue, type Library, type Studio, type StudioApi, type StudioEdit } from './model'

export type PartChange = { partDesign: PartDesign | null } | { forgetPartDesign: string }

interface Props {
  studio: Studio
  shelf: Pick<Shelf, 'packs' | 'packsReady' | 'library' | 'loading' | 'reload'>
  api?: StudioApi
  pets: Profile[]
  pet?: Profile
  chat: Snapshot['chat']
  busy: boolean
  status?: string
  onSelect: (id: string) => void
  onSave?: (change: PartChange) => Promise<void>
  onDirty: (dirty: boolean) => void
  edit?: (change: StudioEdit) => Promise<Snapshot>
  onAffinityDirty: (dirty: boolean) => void
  onAffinityBusy: (busy: boolean) => void
}

// The work and the selected original may have different outfits and dialogue libraries.
// Only use saved lines from the original's effective library, never a work's draft or its audio.
function usePetLines(api: StudioApi | undefined, id: string | undefined, saved?: Library) {
  const current = saved?.id === id ? saved : undefined
  const [result, setResult] = useState<{ id: string; library?: Library; failed?: boolean }>()
  const [version, retry] = useState(0)
  useEffect(() => {
    if (!id || !api || current) return
    let active = true
    void api.loadBook(id).then(library => {
      if (active) setResult({ id, library: library?.id === id ? library : undefined })
    }, () => {
      if (active) setResult({ id, failed: true })
    })
    return () => { active = false }
  }, [id, api, current, version])
  const own = result?.id === id ? result : undefined
  return {
    lines: (current ?? own?.library)?.lines.map(({ id, text }) => ({ id, name: text })),
    failed: !current && own?.failed,
    retry: () => { setResult(undefined); retry(v => v + 1) },
  }
}

export function PartWorkbench({ studio, shelf, api, pets, pet, chat, busy, status, edit,
  onSelect, onSave, onDirty, onAffinityDirty, onAffinityBusy }: Props) {
  const originals = pets.filter(item => item.enabled)
  const pack = shelf.packs.find(item => item.packId === pet?.packId)
  const id = pack && pet ? bookId({ ...pet, dialogue: pet.dialogue ?? defaultDialogue() }, studio) : undefined
  const { lines, failed, retry } = usePetLines(api, id, shelf.library)
  // Preserve the editor only across this exclusive removal (one revision).
  // Trials, validation and subsequent saves must still use the live revision.
  const [cleanup, remember] = useState<{ owner: string; revision: number; removed: string; key: number }>()
  const [reusing, setReusing] = useState(false)
  const editorRevision = pet && cleanup?.owner === pet.id && (pet.revision === cleanup.revision ||
    (pet.revision === cleanup.revision + 1 && !pet.partDesigns?.[cleanup.removed])) ? cleanup.key : pet?.revision
  const packNames = new Map(shelf.packs.map(p => [p.packId, p.displayName]))
  return <div className="fs-body fs-part-body">
    <div className="fs-row">
      <label>原件 <select aria-label="部位互动精灵" value={pet?.id ?? ''} disabled={busy || !originals.length}
        onChange={event => onSelect(event.target.value)}>
        {!pet && <option value="">请选择精灵</option>}
        {originals.map(item => <option key={item.id} value={item.id}>{item.name} · {shortId(item.id)}</option>)}
      </select></label>
      {pack && <strong>当前穿戴 · {pack.displayName}</strong>}
      {status && <span role="status">{status}</span>}
    </div>
    <p>为原件当前穿戴的形象设置互动。分身跟随原件，工作台里的作品草稿保持不变。</p>
    {api && onSave && pet && <PartDesignManager key={pet.id} pet={pet}
      packs={shelf.packsReady ? packNames : undefined} loading={shelf.loading} retry={shelf.reload}
      busy={busy} reusing={reusing} onForget={removed => {
        remember({ owner: pet.id, revision: pet.revision, removed, key: editorRevision ?? pet.revision })
        return onSave({ forgetPartDesign: removed })
      }} />}
    {api && !onSave && <p role="alert">档案暂不可写，已暂停编辑和清理。请检查精灵设置。</p>}
    {!api ? <p>请在桌面版精灵小屋打开部位互动。</p> :
      !pet ? <p>请先启用并选择一只精灵。</p> :
      !pet.packId ? <p>内置形象使用默认互动。请先给本只精灵换上已安装的形象包。</p> :
      !pack ? shelf.loading ? <p role="status">正在读取形象…</p> : <div className="fs-row">
        <p role="alert">无法读取当前穿戴的形象。请重新读取或检查形象包。</p>
        <button onClick={shelf.reload}>重新读取</button>
      </div> : <>
        {failed && <div className="fs-row">
          <p role="alert">无法读取本只台词库，仍可使用自定义短句。</p>
          <button onClick={retry}>重新读取台词</button>
        </div>}
        <PartStudio key={pet.id + '/' + pet.packId + '/' + editorRevision} pet={pet} pack={pack} chat={chat}
          edit={edit} packNames={packNames} editorRevision={editorRevision} onReusing={setReusing}
          lines={lines} disabled={busy || !onSave} onDirty={onDirty}
          onSave={partDesign => onSave ? onSave({ partDesign }) : Promise.reject('档案暂不可写。')} />
      </>}
    {api && onSave && pet && <AffinitySettings pet={pet} onDirty={onAffinityDirty} onBusy={onAffinityBusy} />}
  </div>
}
