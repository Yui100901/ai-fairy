import './services.css'
import { SizeSettings, type SizeChoice } from './SizeSettings'
import { PrivateEditor } from '../panels/chat/memory/Editor'
import { PetModel } from '../panels/chat/settings/PetModel'
import type { ModelSettings } from '../panels/chat/settings/model'
import { useEffect, useRef, useState } from 'react'
import { useLocalVoices, voiceKey, type Speech } from '../voice/speech'
import { PetSpeech } from '../voice/settings/PetSpeech'
import type { TtsApi, TtsConfig } from '../voice/tts'
import { Wardrobe } from '../wardrobe/Wardrobe'
import { Fairy } from '../appearance/Fairy'
import { defaultShortcuts } from '../pet/Play'
import { Shortcuts } from '../pet/Shortcuts'
import { dshPet, pets, type Builtin, type Provider } from '../preview/model'
import { appNames, shortId, type Group, type Patch, type Profile, type Recovery, type Snapshot } from './model'

interface EditorProps {
  original: Profile
  modelSettings?: ModelSettings
  persistent: boolean
  tts?: TtsConfig
  ttsApi?: TtsApi
  speech?: Speech
  group?: Group
  canScaleGroups?: boolean
  custom?: Partial<Record<Builtin, boolean>>
  onExecutable?: (appId: Builtin, clear: boolean) => Promise<void>
  onSave: (pet: Profile, changes: Patch) => Promise<void>
  onClose: () => void
}

export function Editor({ original, modelSettings, persistent, custom, onExecutable, onSave, onClose,
  tts, ttsApi, speech, group, canScaleGroups }: EditorProps) {
  const grouped = !!group?.copies.length
  const [size, resize] = useState<SizeChoice>({ target: 0 })
  const ref = useRef<HTMLDialogElement>(null)
  const voices = useLocalVoices(!tts)
  const [modelDirty, setModelDirty] = useState(false)
  const [base, setBase] = useState(original)
  const [draft, setDraft] = useState(original)
  const [aliasList, setAliasList] = useState(original.aliases?.join('，') ?? '')
  const unlinkedMode = useRef<Profile['mode']>('manual')
  const [saving, setBusy] = useState(false)
  const [renaming, setRenaming] = useState(false)
  const [importing, setImporting] = useState(false)
  const [selecting, setSelecting] = useState(false)
  const busy = saving || importing || selecting
  const [previous, setPrevious] = useState(original.previousLook)
  const [available, setAvailable] = useState<string[]>([])
  const [resetDisplay, setResetDisplay] = useState(false)
  const [message, setMessage] = useState('')
  useEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])

  function change(patch: Patch) {
    const switching = patch.packId !== undefined && patch.packId !== draft.packId
    if (patch.modelSettings !== undefined) setResetDisplay(false)
    else if (switching) setResetDisplay(!!draft.modelSettings)
    setDraft(prev => ({ ...prev, ...(switching && { modelSettings: undefined }), ...patch }))
  }
  const selectProgram = async (clear: boolean) => {
    if (!onExecutable || busy || draft.app === 'unbound') return
    setSelecting(true)
    setMessage('')
    try { await onExecutable(draft.app, clear) }
    catch {
      setMessage(clear ? '未能恢复自动识别，请检查本机配置目录权限。'
        : '无法设置跟随程序。请选择对应的桌面主程序或 .app，确认配置目录可写。')
    } finally { setSelecting(false) }
  }
  const submit = async () => {
    if (busy || renaming || modelDirty || !draft.name.trim()) return
    const patch: Patch = {}
    const aliases = [...new Set(aliasList.split(/[,，、]/).map(a => a.trim()).filter(Boolean))]
    if (aliases.length > 8 || aliases.some(a => Array.from(a).length > 12 || /\p{Cc}/u.test(a))) {
      setMessage('最多可设置 8 个别名，每个别名限 12 个可见字符。')
      return
    }
    if (JSON.stringify(aliases) !== JSON.stringify(original.aliases ?? [])) patch.aliases = aliases
    if (original.runtime === 'dsh' && original.runtime !== draft.runtime) {
      patch.dshEnabled = false
      patch.dshBalance = false
    }
    const normalized = { ...draft, name: draft.name.trim(), voice: draft.voice.trim() }
    for (const key of ['name', 'appearance', 'packId', 'voice', 'alerts', 'app', 'runtime', 'mode'] as const) {
      if (normalized[key] !== original[key]) Object.assign(patch, { [key]: normalized[key] })
    }
    if (JSON.stringify(draft.modelSettings ?? null) !== JSON.stringify(original.modelSettings ?? null)) {
      patch.modelSettings = draft.modelSettings ?? null
    }
    if (size.percent !== undefined) {
      if (size.target === 0) {
        if (original.scale !== size.percent / 100) patch.scale = size.percent / 100
      } else {
        if (!canScaleGroups || (typeof size.target === 'number' && group?.copies[size.target - 1] === undefined)) {
          setMessage('分身已收回，请重新选择调节范围。')
          return
        }
        patch.groupScale = { target: size.target, percent: size.percent }
      }
    }
    if (tts && draft.tts !== original.tts) patch.tts = draft.tts
    const previousShortcuts = original.shortcuts ?? defaultShortcuts
    if (draft.shortcuts && (draft.shortcuts.length !== previousShortcuts.length ||
      draft.shortcuts.some((id, index) => id !== previousShortcuts[index]))) {
      patch.shortcuts = draft.shortcuts
    }
    setBusy(true)
    setMessage('')
    try {
      if (Object.keys(patch).length) await onSave(base, patch)
      onClose()
    } catch (reason) {
      setMessage(typeof reason === 'string' ? reason : '未保存。请关闭后重新打开设置，检查是否有更新或写入错误。')
      setBusy(false)
    }
  }

  return (
    <dialog className={'editor pet-editor ' + draft.appearance} ref={ref} aria-labelledby="edit-title"
      onCancel={event => { event.preventDefault(); if (!busy) onClose() }}>
      <form onSubmit={event => { event.preventDefault(); void submit() }}>
        <div className="editor-heading">
          <h2 id="edit-title">精灵设置</h2>
          <small title={base.id}>{shortId(base.id)}</small>
          <button type="button" aria-label="关闭设置" onClick={onClose} disabled={busy}>×</button>
        </div>
        <fieldset disabled={busy}>
          <label>昵称<input required maxLength={12} value={draft.name}
            onChange={event => change({ name: event.target.value })} /></label>
          <label>语音别名<input placeholder="用逗号分隔，最多 8 个" value={aliasList}
            onChange={event => setAliasList(event.target.value)} /></label>
          {(modelSettings || tts) && <div className="pet-services" role="group" aria-label="这只精灵的服务">
            {modelSettings && <PetModel settings={modelSettings} pet={base} grouped={grouped} onDirty={setModelDirty} lock={setBusy} saved={setBase} />}
            {tts && <PetSpeech config={tts} pet={draft} speech={speech} network={!!ttsApi}
              grouped={grouped} change={tts => change({ tts })} />}
          </div>}
          <SizeSettings original={original.scale} group={group} canScaleGroups={canScaleGroups}
            choice={size} change={resize} />
          <p className="follow-note">仅换装会保留这只精灵的身份、聊天设置与私人资料。</p>
          <div className="choices" aria-label="选择形象" role="group">
            {[...pets, dshPet].map(p => (
              <button className={p.id} key={p.id} type="button"
                aria-pressed={!draft.packId && p.id === draft.appearance} onClick={() => change({ appearance: p.id, packId: null })}>
                <Fairy target={'appearance-picker/' + p.id} instanceId={original.id} appearance={p.id} pose="idle" size={66} />
                {p.id === 'codex' ? '白龙' : p.id === 'dsh' ? '蓝鲸' : '星猫'}
              </button>
            ))}
          </div>
          {previous && (!previous.packId || available.includes(previous.packId)) && <button className="undo" type="button" onClick={() => change({ ...previous, modelSettings: previous.modelSettings ?? null })}>
            选回上次形象
          </button>}
          {persistent && <Wardrobe packId={draft.packId} choose={packId => change({ packId })}
            displaySettings={draft.modelSettings ?? undefined}
            changeDisplay={settings => change({ modelSettings: settings ?? null })}
            onBusy={setImporting} onRenaming={setRenaming} onListed={setAvailable}
            onRemoved={id => { if (previous?.packId === id) setPrevious(null) }} />}
          {resetDisplay && <p role="status" className="follow-note">已切换形象，将按新形象重新选择显示方式、取景和动作。</p>}
          {persistent && <label>关联启动
            <input type="checkbox" checked={draft.mode === 'follow'} onChange={e => {
              if (e.target.checked) unlinkedMode.current = draft.mode
              change({ mode: e.target.checked ? 'follow' : unlinkedMode.current,
                app: e.target.checked && draft.app === 'unbound' ? 'codex' : draft.app })
            }} />
          </label>}
          {persistent && draft.mode !== 'follow' && <label>出场方式
            <select value={draft.mode} onChange={e => change({ mode: e.target.value as Profile['mode'] })}>
              <option value="manual">手动召唤</option>
              <option value="resident">常驻桌面</option>
            </select>
          </label>}
          {persistent && draft.mode === 'follow' && <>
            <label>跟随软件
              <select value={draft.app} onChange={e => change({ app: e.target.value as Builtin })}>
                {[...pets, dshPet].map(p => <option key={p.id} value={p.id}>
                  {p.id === 'dsh' ? 'DeepSeek Harness' : appNames[p.id]}
                </option>)}
              </select>
            </label>
            <p className="follow-note">AI精灵运行时，打开所选桌面软件会召唤这只精灵，检测到软件退出约 15 秒后自动收起。
              手动召唤的精灵会保留。此设置不改变对话程序或系统登录启动。</p>
          </>}
          {persistent && draft.mode === 'follow' && draft.app !== 'unbound' && onExecutable &&
            <details>
              <summary>{appNames[draft.app]} · {custom?.[draft.app] ? '已指定主程序' : '自动识别安装位置'}</summary>
              <p>非标准安装可选择桌面主程序，macOS 请选择 .app。仅在本机比对路径，不会运行该文件。
                此项立即应用于所有跟随 {appNames[draft.app]} 的精灵。</p>
              <button type="button" className="edit" onClick={() => void selectProgram(false)}>选择桌面主程序</button>
              {custom?.[draft.app] && <button type="button" className="edit"
                onClick={() => void selectProgram(true)}>恢复自动识别</button>}
            </details>}
          {draft.runtime !== 'dsh' && <label>额度提醒<input type="checkbox" checked={draft.alerts}
            onChange={e => change({ alerts: e.target.checked })} /></label>}
          <Shortcuts value={draft.shortcuts} onChange={shortcuts => change({ shortcuts })} disabled={busy} />
          {modelSettings && <PrivateEditor key={base.id} petId={base.id} preview={modelSettings.preview} />}
          <details>
            <summary>{tts ? '软件绑定' : '软件绑定与音色偏好'}</summary>
            <label>对话程序
              <select value={draft.runtime} onChange={e => change({ runtime: e.target.value as Provider })}>
                <option value="unbound">未关联</option>
                {[...pets, dshPet].map(p => <option key={p.id} value={p.id}>{appNames[p.id]}</option>)}
              </select>
            </label>
            {!tts && <label>离线朗读音色
              <select value={draft.voice} onChange={e => change({ voice: e.target.value })}>
                <option value="">自动选择本机音色</option>
                {draft.voice && !voices.some(v => voiceKey(v) === draft.voice) &&
                  <option value={draft.voice}>原有偏好 · {draft.voice}</option>}
                {voices.map(v => <option key={voiceKey(v)} value={voiceKey(v)}>{v.name} · {v.lang}</option>)}
              </select>
            </label>}
            {!tts && <p>{voices.length ? '只使用系统标记为本机的音色。' : '暂无本机音色，可继续使用文字。'}</p>}
            <p>仅官方聊天跟随此程序。直连模型另行设置。</p>
          </details>
        </fieldset>
        {message && <p className="error" role="alert">{message}</p>}
        <div className="editor-actions">
          <small>{modelDirty ? '请先保存或放弃聊天模型修改' : renaming ? '请先保存名称或取消重命名' : persistent ? '仅保存在这台设备' : '预览设置在刷新后重置'}</small>
          <button type="submit" disabled={busy || renaming || modelDirty || !draft.name.trim()}>{selecting ? '选择中…' : busy ? '保存中…' : '保存'}</button>
        </div>
      </form>
    </dialog>
  )
}

export function ConfigNotice({ snapshot, failed, recover, reload }: {
  snapshot: Snapshot
  failed: boolean
  recover: (source: Recovery) => Promise<void>
  reload: () => Promise<void>
}) {
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  async function restore(source: Recovery) {
    setBusy(true)
    try { await recover(source) }
    catch { setMessage('恢复失败，原始配置仍保留。') }
    finally { setBusy(false) }
  }
  if (!failed && snapshot.status === 'ready') return snapshot.legacyIsolated
    ? <p className="config-note" role="status">已隔离旧版数据，原件仍保留。当前档案独立保存。</p> : null
  return (
    <div className="config-note" role="alert">
      {failed || snapshot.status === 'unavailable' ? <>
        无法读取设置，已暂停写入。<button onClick={() => void reload()}>重试</button>
      </> : snapshot.status === 'future'
        ? '设置由较新版本创建。请升级后再修改，原文件将保留。'
        : <>
          设置已损坏。恢复时将保留原文件。
          {snapshot.hasBackup && <button disabled={busy} onClick={() => void restore('backup')}>恢复备份</button>}
          <button disabled={busy} onClick={() => void restore('defaults')}>使用默认设置</button>
          {message}
        </>}
    </div>
  )
}
