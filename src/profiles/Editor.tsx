import './services.css'
import { PetReminders, type Center, type Focus } from '../reminders/Settings'
import './editorTabs.css'
import { PetQuotaSource, type Routing } from '../panels/quota/routing'
import type { QuotaApi } from '../quota/api'
import { DshPanel } from '../diagnostics/DshPanel'
import { LocalRules, PetGrant, type PetStudio } from '../studio/Modules'
import { CopyCategory } from './ActionCategory'
import { isCategory } from './actionCategories'
import { PublishedRules } from './PublishedRules'
import type { AddressPreferences } from '../voice/AddressEntry'
import { TabList, TabPanel } from './Tabs'
import { CoveredPreviews } from '../appearance/previewVisibility'
import { InteractionSettings, interactionLabels, type InteractionLife, type InteractionPage } from './InteractionSettings'
import type { LifePage } from '../social/Settings'
import { SizeSettings, type SizeChoice } from './SizeSettings'
import { PrivateEditor } from '../panels/chat/memory/Editor'
import { PetModel } from '../panels/chat/settings/PetModel'
import type { ModelSettings } from '../panels/chat/settings/model'
import { lazy, Suspense, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { useLocalVoices, voiceKey, type Speech } from '../voice/speech'
import { PetSpeech } from '../voice/settings/PetSpeech'
import type { TtsApi, TtsConfig } from '../voice/tts'
import { Wardrobe } from '../wardrobe/Wardrobe'
import { Fairy } from '../appearance/Fairy'
import { defaultShortcuts } from '../pet/Play'
import { Shortcuts } from '../pet/Shortcuts'
import { dshPet, pets, type Builtin, type Provider } from '../preview/model'
import { appNames, shortId, type Group, type Patch, type Profile, type Recovery, type Snapshot } from './model'

const InstanceActions = lazy(async () => ({ default: (await import('../studio/actions/InstanceActions')).InstanceActions }))

const pages = [
  ['basic', '基础设置'], ['appearance', '形象'], ['conversation', '对话设置'],
  ['interaction', '互动'], ['memory', '人设与记忆'],
] as const
type Page = typeof pages[number][0]

interface EditorProps {
  initialPage?: 'basic' | 'conversation' | 'model' | 'voice' | 'work' | 'actions' | 'notices'
  reminders?: Center
  reminderFocus?: Focus
  actionJump?: number
  requested?: string
  life?: InteractionLife
  original: Profile
  modelSettings?: ModelSettings
  persistent: boolean
  tts?: TtsConfig
  ttsApi?: TtsApi
  speech?: Speech
  group?: Group
  canScaleGroups?: boolean
  workTarget?: ReactNode
  routing?: Routing
  quota?: QuotaApi
  walletEpoch?: number
  studio?: PetStudio
  addressPrefs?: AddressPreferences
  onSave: (pet: Profile, changes: Patch) => Promise<void>
  onOpenParts?: () => void
  onClose: () => void
}

export function Editor({ original, modelSettings, persistent, workTarget, routing, quota, walletEpoch,
  studio, addressPrefs, onSave, onClose, onOpenParts, reminders, reminderFocus,
  tts, ttsApi, speech, group, canScaleGroups, initialPage = 'basic', life, actionJump, requested }: EditorProps) {
  const prefix = useId() + '-'
  const [page, select] = useState<Page>(
    initialPage === 'work' || initialPage === 'actions' || initialPage === 'notices' ? 'interaction'
    : initialPage === 'model' || initialPage === 'voice' ? 'conversation'
    : initialPage)
  const active = page === 'memory' && !modelSettings ? 'basic' : page
  const [interaction, selectInteraction] = useState<InteractionPage>(
    initialPage === 'work' || initialPage === 'notices' ? initialPage : initialPage === 'actions' ? 'daily' : 'user')
  const [psychologyDraft, setPsychologyDraft] = useState(false)
  useEffect(() => {
    if (actionJump) {
      select('interaction')
      selectInteraction('daily')
    }
  }, [actionJump])
  const interactionPrefix = prefix + 'interaction-'
  const grouped = !!group?.copies.length
  const [size, resize] = useState<SizeChoice>({ target: 0 })
  const ref = useRef<HTMLDialogElement>(null)
  const saveFirst = useRef<HTMLDialogElement>(null)
  const voiceSection = useRef<HTMLElement>(null)
  const pendingScrollVoice = useRef(initialPage === 'voice')
  const voices = useLocalVoices(!tts && active === 'conversation')
  const [lifePending, setLifePending] = useState<LifePage>()
  const [memoryDirty, setMemoryDirty] = useState(false)
  const [independentBusy, lock] = useState(false)
  const [modelDirty, setModelDirty] = useState(false)
  const [mappingDirty, setMappingDirty] = useState(false)
  const [base, setBase] = useState(original)
  // An external change can invalidate the saved look or revoke access while the dialog is open.
  const current = modelSettings?.snapshot.pets.find(pet => pet.id === original.id) ?? base
  const [draft, setDraft] = useState(original)
  const [ruleError, setRuleError] = useState('')
  const [ruleDraft, setRuleDraft] = useState(false)
  const [source, selectSource] = useState<string>(routing?.pref.selected[original.id] ?? '')
  const legacy = addressPrefs?.settings.aliases[original.id]
  const [initialAliases] = useState(() => [...new Set([...(original.aliases ?? []),
    ...(legacy ?? '').split(/[,，、;；\n]/u).map(a => a.trim()).filter(Boolean)])].join('，'))
  const [aliasList, setAliasList] = useState(initialAliases)
  const unlinkedMode = useRef<Profile['mode']>('manual')
  const [saving, setBusy] = useState(false)
  const [renaming, setRenaming] = useState(false)
  const [wardrobeStatus, setWardrobeStatus] = useState('')
  const busy = saving || !!wardrobeStatus || independentBusy
  const blocked: [Page, string, InteractionPage?] | undefined = !draft.name.trim() ? ['basic', '请填写昵称']
    : renaming ? ['appearance', '请先保存名称或取消重命名']
    : mappingDirty ? ['appearance', '请先保存或放弃本只动作映射']
    : modelDirty ? ['conversation', '请先保存或放弃聊天模型修改']
    : psychologyDraft ? ['interaction', '请先保存或放弃性格修改', 'traits']
    : lifePending ? ['interaction', '请先保存或放弃互动修改', lifePending]
    : ruleError ? ['interaction', ruleError, 'rules']
    : ruleDraft ? ['interaction', '请先保存或放弃动作库规则草稿', 'rules']
    : memoryDirty ? ['memory', '请先保存或放弃人设与记忆草稿'] : undefined
  const destination = blocked?.[2]
  const previousShortcuts = original.shortcuts ?? defaultShortcuts
  const basicDirty = draft.name.trim() !== original.name || draft.mode !== original.mode ||
    draft.app !== original.app || draft.alerts !== original.alerts ||
    (size.percent !== undefined && (size.target !== 0 || original.scale !== size.percent / 100)) ||
    (!!routing && source !== (routing.pref.selected[original.id] ?? ''))
  const appearanceDirty = draft.appearance !== original.appearance || draft.packId !== original.packId ||
    JSON.stringify(draft.modelSettings ?? null) !== JSON.stringify(original.modelSettings ?? null)
  const modelProfileDirty = draft.runtime !== original.runtime ||
    (draft.runtime === 'dsh' && (!!draft.dshEnabled !== !!original.dshEnabled || !!draft.dshBalance !== !!original.dshBalance))
  const voiceDirty = draft.voice.trim() !== original.voice || aliasList !== initialAliases ||
    (!!tts && draft.tts !== original.tts)
  const interactionProfileDirty = JSON.stringify(draft.behavior ?? {}) !== JSON.stringify(original.behavior ?? {}) ||
    draft.networkStrip !== original.networkStrip ||
    (!!draft.shortcuts && (draft.shortcuts.length !== previousShortcuts.length ||
      draft.shortcuts.some((id, index) => id !== previousShortcuts[index])))
  const profileDirty = basicDirty || appearanceDirty || modelProfileDirty || voiceDirty || interactionProfileDirty
  const independentOnly = active === 'memory' ||
    (active === 'interaction' && (interaction === 'work' || interaction === 'traits' || interaction === 'debug'))
  const footerNote = active === 'memory'
    ? (profileDirty ? '本页独立加密保存；其他页签有待保存修改' : '本页人设与记忆独立加密保存')
    : active === 'conversation'
      ? (profileDirty ? '对话程序、别名与朗读设置点右侧保存；聊天模型独立保存' : '对话程序、别名与朗读设置点右侧保存；聊天模型请点页内「保存模型绑定」')
      : active === 'interaction' && interaction === 'work'
        ? (profileDirty ? '工作联动开关即时生效；其他页签有待保存修改' : '工作联动开关即时生效')
        : active === 'interaction' && (interaction === 'traits' || interaction === 'debug')
          ? (profileDirty ? '本页心理配置独立保存；其他页签有待保存修改' : '本页心理配置独立保存')
          : active === 'interaction'
            ? (profileDirty ? '快捷动作与场景规则点右侧保存；互动偏好在页内单独保存' : '互动偏好请点页内「保存互动偏好」；快捷动作与规则点右侧保存')
            : profileDirty ? '有未保存修改，点击右侧保存生效'
              : persistent ? '仅保存在这台设备' : '预览设置在刷新后重置'
  const [previous, setPrevious] = useState(original.previousLook)
  const [available, setAvailable] = useState<string[]>([])
  const [resetDisplay, setResetDisplay] = useState(false)
  const [message, setMessage] = useState('')
  useEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    dialog.querySelector<HTMLElement>('[role=tab][aria-selected=true]')?.focus({ preventScroll: true })
    return () => dialog.close()
  }, [])

  const pendingFocus = useRef<HTMLInputElement | string | null>(null)
  useLayoutEffect(() => {
    if (active === 'conversation' && pendingScrollVoice.current) {
      pendingScrollVoice.current = false
      voiceSection.current?.scrollIntoView?.({ block: 'start' })
    }
    const target = pendingFocus.current
    pendingFocus.current = null
    // Disabling the submitting fieldset can drop keyboard focus onto the document.
    if (target instanceof HTMLInputElement) target.focus()
    else if (target || (ref.current?.open && (document.activeElement === document.body ||
      document.activeElement?.matches(':disabled')))) {
      document.getElementById('tab-' + (target ?? prefix + active))?.focus({ preventScroll: true })
    }
  }, [active, busy, prefix, interaction])
  function reveal(id: Page | 'model' | 'voice', target?: HTMLInputElement | null) {
    const resolved: Page = id === 'model' || id === 'voice' ? 'conversation' : id
    if (id === 'voice' && !target) pendingScrollVoice.current = true
    if (resolved === active) {
      if (id === 'voice' && !target) {
        pendingScrollVoice.current = false
        voiceSection.current?.scrollIntoView?.({ block: 'start' })
      }
      ;(target ?? document.getElementById('tab-' + prefix + resolved))?.focus()
      return
    }
    pendingFocus.current = target ?? prefix + resolved
    select(resolved)
  }
  function revealBlocked() {
    if (!blocked) return
    if (!destination) return reveal(blocked[0])
    pendingFocus.current = interactionPrefix + destination
    selectInteraction(destination)
    select('interaction')
  }
  function panel(id: Page, content: ReactNode) {
    return <TabPanel className={id === 'interaction' ? 'pet-panel pet-interaction' : 'pet-panel'}
      id={prefix + id} selected={active === id} lazy>
      <fieldset disabled={busy || active !== id}>{content}</fieldset>
    </TabPanel>
  }

  function change(patch: Patch) {
    const switching = patch.packId !== undefined && patch.packId !== draft.packId
    if (patch.modelSettings !== undefined) setResetDisplay(false)
    else if (switching) setResetDisplay(!!draft.modelSettings)
    setDraft(prev => ({ ...prev, ...(switching && { modelSettings: undefined }), ...patch }))
  }
  const submit = async (destination: 'close' | 'parts' | 'saveParts' = 'close') => {
    if (busy) return
    if (blocked) return revealBlocked()
    const patch: Patch = {}
    const aliases = [...new Set(aliasList.split(/[,，、]/).map(a => a.trim()).filter(Boolean))]
    const aliasesEdited = aliasList !== initialAliases
    if (aliasesEdited && (aliases.length > 8 || aliases.some(a => Array.from(a).length > 12 || /\p{Cc}/u.test(a)))) {
      reveal('voice', ref.current?.querySelector<HTMLInputElement>('[name=aliases]'))
      setMessage('最多可设置 8 个别名，每个别名限 12 个可见字符。')
      return
    }
    if (aliasesEdited && JSON.stringify(aliases) !== JSON.stringify(original.aliases ?? [])) patch.aliases = aliases
    if (JSON.stringify(draft.behavior ?? {}) !== JSON.stringify(original.behavior ?? {})) patch.behavior = draft.behavior ?? {}
    if (draft.runtime === 'dsh') {
      if (!!draft.dshEnabled !== !!original.dshEnabled) patch.dshEnabled = !!draft.dshEnabled
      if (!!draft.dshBalance !== !!original.dshBalance) patch.dshBalance = !!draft.dshBalance
    }
    if (original.runtime === 'dsh' && original.runtime !== draft.runtime) {
      patch.dshEnabled = false
      patch.dshBalance = false
    }
    const normalized = { ...draft, name: draft.name.trim(), voice: draft.voice.trim() }
    for (const key of ['name', 'appearance', 'packId', 'voice', 'networkStrip', 'alerts', 'app', 'runtime', 'mode'] as const) {
      if (normalized[key] !== original[key]) Object.assign(patch, { [key]: normalized[key] })
    }
    if (JSON.stringify(draft.modelSettings ?? null) !== JSON.stringify(original.modelSettings ?? null)) {
      patch.modelSettings = draft.modelSettings ?? null
    }
    if (size.percent !== undefined) {
      if (size.target === 0) {
        if (original.scale !== size.percent / 100) patch.scale = size.percent / 100
      } else {
        if (!canScaleGroups) {
          resize({ target: 0 })
          setMessage('当前无法调整分身或整组大小，已撤销大小修改。请核对后再保存。')
          reveal('basic')
          return
        }
        if (typeof size.target === 'number' && group?.copies[size.target - 1] === undefined) {
          reveal('basic')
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
    const routeChanged = routing && source !== (routing.pref.selected[original.id] ?? '')
    if (destination === 'parts' && (Object.keys(patch).length || (aliasesEdited && legacy) || routeChanged)) {
      saveFirst.current?.showModal()
      return
    }
    setBusy(true)
    setMessage('')
    try {
      if (Object.keys(patch).length) await onSave(base, patch)
      // Commit WebView-only choices after the native profile accepted all its changes.
      if (aliasesEdited && legacy) addressPrefs?.clearLegacy(original.id)
      if (routeChanged) routing.select(original.id, source)
      if (destination !== 'close' && onOpenParts) onOpenParts()
      else onClose()
    } catch (reason) {
      setMessage(typeof reason === 'string' ? reason : '未保存。请关闭后重新打开设置，检查是否有更新或写入错误。')
      setBusy(false)
    }
  }

  return (
    <dialog className={'editor pet-editor ' + draft.appearance} ref={ref} aria-labelledby={prefix + 'title'}
      onCancel={event => { event.preventDefault(); if (!busy) onClose() }}>
      <form onSubmit={event => { event.preventDefault(); void submit() }}>
        <div className="editor-heading">
          <h2 id={prefix + 'title'}>精灵设置</h2>
          <strong title={base.name}>{base.name}</strong>
          <small title={base.id}>{shortId(base.id)}</small>
          <button type="button" aria-label="关闭设置" onClick={onClose} disabled={busy}>×</button>
        </div>
        <TabList className="pet-tabs" label="精灵设置分区" prefix={prefix} active={active} select={select}
          dirty={{
            basic: basicDirty,
            appearance: appearanceDirty || renaming || mappingDirty,
            conversation: modelProfileDirty || modelDirty || voiceDirty,
            interaction: interactionProfileDirty || !!lifePending || psychologyDraft || ruleDraft,
            memory: memoryDirty,
          }}
          tabs={pages.filter(([id]) => id !== 'memory' || modelSettings)} />
        <div className="pet-panels">
          {panel('basic', <>
            <section className="pet-fields">
              <label>昵称<input required maxLength={12} value={draft.name}
                onChange={event => change({ name: event.target.value })} /></label>
            </section>
            <SizeSettings original={original.scale} group={group} canScaleGroups={canScaleGroups}
              choice={size} change={resize} />
            {(persistent || routing || draft.runtime !== 'dsh') && <section className="pet-fields">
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
              {routing && <PetQuotaSource routing={routing} pet={draft} value={source} change={selectSource} />}
              {(draft.runtime !== 'dsh' || (source && source !== 'off')) && <label>额度提醒<input type="checkbox" checked={draft.alerts}
                onChange={e => change({ alerts: e.target.checked })} /></label>}
            </section>}
          </>)}

          {panel('appearance', <CoveredPreviews.Provider value={active !== 'appearance'}>
            <section className="pet-fields">
              <h3>内置形象</h3>
              <p className="follow-note">仅换装会保留这只精灵的身份、聊天设置与私人资料。</p>
              <div className="choices" aria-label="选择形象" role="group">
                {[...pets, dshPet].map(p => (
                  <button className={p.id} key={p.id} type="button"
                    aria-pressed={!draft.packId && p.id === draft.appearance} onClick={() => change({ appearance: p.id, packId: null })}>
                    <Fairy target={'appearance-picker/' + p.id} instanceId={original.id} appearance={p.id}
                      pose="idle" size={66} still={active !== 'appearance'} />
                    {p.id === 'codex' ? '白龙' : p.id === 'dsh' ? '蓝鲸' : '星猫'}
                  </button>
                ))}
              </div>
              {previous && (!previous.packId || available.includes(previous.packId)) && <button className="undo" type="button" onClick={() => change({ ...previous, modelSettings: previous.modelSettings ?? null })}>
                选回上次形象
              </button>}
            </section>
            {persistent && <Wardrobe packId={draft.packId} choose={packId => change({ packId })}
              displaySettings={draft.modelSettings ?? undefined}
              changeDisplay={settings => change({ modelSettings: settings ?? null })}
              onStatus={setWardrobeStatus} onRenaming={setRenaming} onListed={setAvailable}
              onRemoved={id => { if (previous?.packId === id) setPrevious(null) }} />}
            {persistent && base.enabled && (base.packId ?
              <Suspense fallback={<p role="status">正在载入动作映射…</p>}>
                <InstanceActions key={base.id + '/' + base.packId} profile={current} appearanceId={base.packId}
                  changed={draft.packId !== base.packId} lock={lock} onDirty={setMappingDirty} />
              </Suspense> : draft.packId && <p className="follow-note">保存形象后可单独编辑本只动作映射。</p>)}
            {resetDisplay && <p role="status" className="follow-note">已切换形象，将按新形象重新选择显示方式、取景和动作。</p>}
          </CoveredPreviews.Provider>)}

          {panel('conversation', <>
            <section className="pet-fields">
              <label>对话程序
                <select value={draft.runtime} onChange={e => change({ runtime: e.target.value as Provider })}>
                  <option value="unbound">未关联</option>
                  {[...pets, dshPet].map(p => <option key={p.id} value={p.id}>{appNames[p.id]}</option>)}
                </select>
              </label>
              <p className="follow-note">仅官方聊天跟随此程序。更改后请用底部「保存」确认。</p>
            </section>
            {persistent && draft.runtime === 'dsh' && <DshPanel key={walletEpoch} profile={draft}
              change={change} api={quota} canQuery={active === 'conversation' && current.generation === base.generation &&
                current.runtime === 'dsh' && !!current.dshEnabled && !!current.dshBalance} />}
            {modelSettings && <PetModel settings={modelSettings} pet={base} grouped={grouped}
              onDirty={setModelDirty} lock={lock} saved={setBase} />}
            <section className="pet-fields" ref={voiceSection}>
              <h3>语音与朗读</h3>
              <label>语音别名<input name="aliases" placeholder="用逗号分隔，最多 8 个" value={aliasList}
                onChange={event => { setAliasList(event.target.value); setMessage('') }} /></label>
              {legacy && <p className="follow-note">已包含原有本机点名别名。修改此栏并保存后，将统一使用这只精灵的语音别名。</p>}
              {!tts && <label>离线朗读音色
                <select value={draft.voice} onChange={e => change({ voice: e.target.value })}>
                  <option value="">自动选择本机音色</option>
                  {draft.voice && !voices.some(v => voiceKey(v) === draft.voice) &&
                    <option value={draft.voice}>原有偏好 · {draft.voice}</option>}
                  {voices.map(v => <option key={voiceKey(v)} value={voiceKey(v)}>{v.name} · {v.lang}</option>)}
                </select>
              </label>}
              {!tts && <p>{voices.length ? '只使用系统标记为本机的音色。' : '暂无本机音色，可继续使用文字。'}</p>}
            </section>
            {studio && <PetGrant pet={base} edit={studio.edit} onBusy={lock} saved={setBase} />}
            {tts && <PetSpeech config={tts} pet={draft} speech={speech} network={!!ttsApi}
              visible={active === 'conversation'} grouped={grouped} change={tts => change({ tts })} />}
          </>)}

          {panel('interaction', <InteractionSettings prefix={interactionPrefix} page={interaction} select={selectInteraction}
            openParts={onOpenParts && (() => void submit('parts'))}
            visible={active === 'interaction'} pet={current} draft={draft} group={grouped}
            roster={modelSettings?.snapshot.pets ?? [current]} studio={studio} change={change}
            onPsychologyDirty={setPsychologyDraft} reveal={reveal} life={life} onPending={setLifePending} onBusy={lock}
            shortcuts={<Shortcuts expanded={!life} saveHint="点击底部「保存」生效。" value={draft.shortcuts} disabled={busy}
              onChange={shortcuts => change({ shortcuts })} />}
            work={workTarget}
            reminderSettings={reminders && <PetReminders center={reminders} pet={current} focus={reminderFocus}
              quota={<>
                <div className="balance-choices">
                  {routing && <PetQuotaSource label="本只提醒显示来源" routing={routing} pet={draft} value={source} change={selectSource} />}
                  {(draft.runtime !== 'dsh' || (source && source !== 'off')) && <label>
                    <input type="checkbox" checked={draft.alerts} onChange={e => change({ alerts: e.target.checked })} />本只接收额度提醒
                  </label>}
                </div>
                <p>来源和开关与基础设置共用，点击底部「保存」生效。下方显示已保存的规则。</p>
              </>} />}
            rules={studio && (scenes => <>
              <PublishedRules pet={current} draft={draft} scenes={scenes} roster={modelSettings?.snapshot.pets} onBusy={lock} onDirty={setRuleDraft} />
              <LocalRules pet={draft} original={original} {...studio} scenes={scenes}
                change={behavior => change({ behavior })} onError={setRuleError}>
                {book => scenes?.length && isCategory(interaction)
                  ? <CopyCategory key={interaction} category={interaction} roster={modelSettings?.snapshot.pets ?? [current]}
                    draft={draft} studio={studio.studio} book={book} change={change} />
                  : null}
              </LocalRules>
            </>)} />)}

          {modelSettings && panel('memory', <PrivateEditor embedded petId={base.id} preview={modelSettings.preview}
            onDirty={setMemoryDirty} onBusy={lock} />)}
        </div>
        <footer>
          {requested && <p role="status" className="error">当前草稿已保留。请关闭本页后再打开{requested}的动作。</p>}
          {message && <p className="error" role="alert">{message}</p>}
          <div className="editor-actions">
            <small role="status" aria-atomic="true" className={blocked ? 'editor-blocked-note' : undefined}>{wardrobeStatus || (blocked ? <>
              {blocked[1]}
              {(active !== blocked[0] || (destination && destination !== interaction)) &&
                <button type="button" disabled={busy} onClick={revealBlocked}>
                  前往{destination ? interactionLabels[destination] : pages.find(([id]) => id === blocked[0])?.[1]}
                </button>}
            </> : footerNote)}</small>
            <button type="submit" className={!profileDirty && !blocked && independentOnly ? 'editor-save-muted' : undefined}
              disabled={busy || !!blocked}>{saving || independentBusy ? '保存中…' : '保存'}</button>
          </div>
        </footer>
      </form>
      {onOpenParts && <dialog className="fs-question" ref={saveFirst} aria-labelledby={prefix + 'parts'}
        onCancel={event => event.stopPropagation()}>
        <p id={prefix + 'parts'}>精灵设置有未保存的修改。保存后将打开当前精灵所穿形象的部位互动。</p>
        <div className="fs-row">
          <button type="button" onClick={() => saveFirst.current?.close()}>取消</button>
          <button type="button" disabled={busy} onClick={() => { saveFirst.current?.close(); void submit('saveParts') }}>
            保存并打开部位互动
          </button>
        </div>
      </dialog>}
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
