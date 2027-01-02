import { isTauri } from '@tauri-apps/api/core'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { DisplayOptions } from '../appearance/DisplayOptions'
import type { ModelSettings } from '../appearance/model3d'
import { useModelRetry } from '../appearance/useModelRetry'
import { Fairy } from '../appearance/Fairy'
import type { Builtin } from '../preview/model'
import type { StudioApi } from '../studio/model'
import type { Pack } from '../wardrobe/Preview'
import { Wardrobe } from '../wardrobe/Wardrobe'
import { shortId, type Profile, type RosterEdit, type Snapshot } from './model'
import './roster.css'

const looks = { codex: '白龙', antigravity: '星猫', dsh: '蓝鲸' }
type Action = { type: 'create' } | { type: 'remove' | 'copy'; pet: Profile }
interface Props {
  pets: Profile[]
  busy: boolean
  edit: (edit: RosterEdit) => Promise<Snapshot>
  studio?: StudioApi
  settings: (pet: Profile) => void
  preview: boolean
  startImport?: boolean
  onWizard?: (open: boolean) => void
}

export function Roster({ pets, busy, edit, studio, settings, preview, startImport, onWizard }: Props) {
  const canImport = !!studio && !preview && isTauri()
  const [action, set] = useState<Action | undefined>(() => pets.length && !startImport ? undefined : { type: 'create' })
  const wizard = action?.type === 'create' || action?.type === 'copy'
  const dialog = useRef<HTMLDialogElement>(null)
  const [importing, showImport] = useState(!!startImport && canImport)
  const [wardrobeStatus, setWardrobeStatus] = useState('')
  const [error, warn] = useState('')
  const [notice, notify] = useState('')
  const [packs, listed] = useState<Pack[]>()
  const [name, rename] = useState('')
  const [modelSettings, changeDisplay] = useState<ModelSettings>()
  const [look, setLook] = useState<string>('codex')
  const target = action && 'pet' in action ? action.pet : undefined
  const model = useModelRetry(target?.generation)
  const stale = target && !pets.some(p => p.id === target.id && p.revision === target.revision)
  const selected = look.startsWith('pack:') ? look.slice(5) : null
  const installed = packs?.find(p => p.packId === selected)
  const missing = !!selected && !installed
  const appearance = target?.appearance ?? (selected ? 'codex' : look as Builtin)
  const packId = target?.packId ?? selected

  useLayoutEffect(() => {
    if (!wizard) return
    const node = dialog.current!
    onWizard?.(true)
    node.showModal()
    return () => {
      node.close()
      onWizard?.(false)
    }
  }, [wizard, onWizard])

  useEffect(() => {
    if (!studio || action?.type !== 'create' || importing) return
    let live = true
    void studio.listPacks().then(items => { if (live) listed(items) })
      .catch(() => { if (live) warn('无法读取已安装形象，仍可选用内置形象。') })
    return () => { live = false }
  }, [action, studio, importing])

  function select(next: string) {
    if (next !== look) changeDisplay(undefined)
    setLook(next)
  }

  function returnToForm(id?: string | null) {
    if (id) select('pack:' + id)
    setWardrobeStatus('')
    showImport(false)
  }

  function begin(step?: Action) {
    set(step)
    warn('')
    notify('')
    rename(step?.type === 'copy' ? step.pet.name : '')
    select('codex')
    listed(undefined)
    showImport(false)
    setWardrobeStatus('')
  }

  async function commit(change: RosterEdit) {
    if (busy || stale) return
    warn('')
    notify('')
    try {
      const next = await edit(change)
      begin()
      if (change.type === 'create' || change.type === 'copy') {
        const pet = next.pets.find(item => !pets.some(p => p.id === item.id))
        if (pet) notify('已创建 ' + pet.name + ' · ' + shortId(pet.id) + '，可在卡片中单独召唤。')
      } else if (change.type === 'remove') notify('已删除 ' + target?.name + ' · ' + shortId(change.petId))
    } catch (reason) {
      warn(typeof reason === 'string' ? reason : '操作未完成，请核对最新名单，检查本机存储和私库后重试。')
    }
  }

  return <section className="roster" id="fairy-roster" aria-label="独立精灵管理">
    <div className="roster-head">
      <strong>独立精灵 · {pets.length}</strong>
      <button disabled={busy || !!action} onClick={() => begin({ type: 'create' })}>创建独立精灵</button>
    </div>
    <p>临时分身与原件共用会话和记忆。停用会保留档案，关闭该精灵的窗口、会话和互动。{preview && '浏览器演示仅在本页有效。'}</p>
    {stale && !wizard && <p role="alert">这只精灵已更改，取消后请重新选择。</p>}
    {action?.type === 'remove' && <div role="group" aria-label="确认永久删除" className="roster-confirm">
      <strong>永久删除 {action.pet.name} · {shortId(action.pet.id)}？</strong>
      <p>将关闭本只及分身，终止请求、录音和朗读，移除其档案、授权、私人资料和记忆。共享模型、作品、形象和台词库会保留。删除后无法撤销。</p>
      <button disabled={busy} onClick={() => begin()}>取消删除</button>
      <button disabled={busy || stale} className="danger"
        onClick={() => void commit({ type: 'remove', petId: action.pet.id })}>确认永久删除</button>
    </div>}
    {wizard && <dialog className="roster-wizard codex" ref={dialog}
      aria-label={importing ? '导入初始形象' : target ? '独立复制精灵' : '创建独立精灵'}
      onCancel={event => {
        event.preventDefault()
        if (!busy && !wardrobeStatus) importing ? returnToForm() : begin()
      }}>
      {importing ? <>
        <button type="button" disabled={!!wardrobeStatus || busy} onClick={() => returnToForm()}>返回创建</button>
        <p>安装形象后仍需填写昵称并确认创建。返回时会取消尚未安装的预览。</p>
        <Wardrobe creating packId={selected} choose={returnToForm} onStatus={setWardrobeStatus} />
        <div className="roster-import-status" role="status" aria-atomic="true">{wardrobeStatus}</div>
      </> : <form className="roster-create" onSubmit={event => {
        event.preventDefault()
        if (!name.trim() || missing) return
        void commit(action.type === 'copy' ? { type: 'copy', petId: action.pet.id, name: name.trim() }
          : { type: 'create', name: name.trim(), appearance, packId, ...(modelSettings && { modelSettings }) })
      }}>
        {!missing && <div className={appearance}>
          <Fairy target="roster" instanceId={target?.id} {...model.display}
            appearance={appearance} packId={packId} modelSettings={target ? target.modelSettings ?? undefined : modelSettings} pose="idle" size={92} />
        </div>}
        <fieldset disabled={busy}>
          <strong>{target ? '独立复制 ' + target.name + ' · ' + shortId(target.id) : '新精灵预览'}</strong>
          <div>
            <label>新昵称<input required maxLength={12} value={name} onChange={e => rename(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) e.preventDefault() }} /></label>
            {!target && <label>初始形象<select value={look} onChange={e => select(e.target.value)}>
              {Object.entries(looks).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
              {missing && <option disabled value={look}>待核对已安装形象</option>}
              {packs?.map(p => <option key={p.packId} value={'pack:' + p.packId}>{p.displayName} · {p.packId}</option>)}
            </select></label>}
            {!target && canImport && <button type="button" onClick={() => {
              warn('')
              listed(undefined)
              showImport(true)
            }}>导入 GLB / VRM 或角色包</button>}
          </div>
          {model.prompt}
          {!target && canImport && <p>简单 2D 图片通常更省资源，3D 模型可能增加 GPU 和电量消耗。</p>}
          {!target && installed && <DisplayOptions pack={installed} settings={modelSettings} change={changeDisplay} />}
          {installed && <p>{installed.model
            ? installed.model.type.toUpperCase() + ' · ' + installed.model.animations.length + ' 个动画片段'
            : installed.actions.length + ' 种动作'} · {installed.lineCount ?? 0} 条台词。此处使用形象及其默认行为，可到工作台组合其他内容。</p>}
          <p>{target && '仅复制可复用的表现设置。'}新精灵有独立标识和空白私人空间，聊天默认关闭，不继承账号、记忆、密钥及联网授权。</p>
          <button type="submit" disabled={stale || missing || !name.trim()}>{target ? '确认独立复制' : '确认创建'}</button>
          <button type="button" onClick={() => begin()}>取消</button>
        </fieldset>
      </form>}
      {missing && packs && <p role="alert">未找到所选形象，请重新选择。</p>}
      {stale && <p role="alert">这只精灵已更改，取消后请重新选择。</p>}
      {error && <p className="error" role="alert">{error}</p>}
    </dialog>}
    {!wizard && error && <p className="error" role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    <ol>
      {pets.map((pet, index) => <li key={pet.id} aria-label={pet.name + ' · ' + shortId(pet.id)}>
        <div className="roster-identity">
          <span className={'roster-avatar ' + pet.appearance} aria-hidden="true">
            <Fairy target={'roster-row/' + pet.id} instanceId={pet.id} appearance={pet.appearance}
              packId={pet.packId} modelSettings={pet.modelSettings ?? undefined} pose="idle" size={32} still />
          </span>
          <span><strong>{pet.name}</strong> <small title={pet.id}>{shortId(pet.id)} · {pet.enabled ? '已启用' : '已停用'}</small></span>
        </div>
        <fieldset disabled={busy || !!action}>
          <button className="roster-move" aria-label="上移" title="上移" disabled={!index} onClick={() => void commit({ type: 'move', petId: pet.id, index: index - 1 })}>↑</button>
          <button className="roster-move" aria-label="下移" title="下移" disabled={index === pets.length - 1} onClick={() => void commit({ type: 'move', petId: pet.id, index: index + 1 })}>↓</button>
          {pet.enabled && <button onClick={() => settings(pet)}>重命名与换装</button>}
          <button onClick={() => begin({ type: 'copy', pet })}>复制为独立精灵</button>
          <button onClick={() => void commit({ type: 'enable', petId: pet.id, enabled: !pet.enabled })}>{pet.enabled ? '停用' : '启用'}</button>
          <button className="danger" onClick={() => begin({ type: 'remove', pet })}>永久删除</button>
        </fieldset>
      </li>)}
    </ol>
  </section>
}
