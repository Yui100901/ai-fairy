import { Conversation, type ConversationSection } from './profiles/Conversation'
import { LiveSource } from './play/broadcast/LiveSource'
import { openChannel } from './runtime/channel'
import { ChatSettings } from './panels/chat/settings'
import { CoveredPreviews } from './appearance/previewVisibility'
import { ExportProgram } from './solo/ExportDialog'
import { FairyStudio } from './studio/Workbench'
import { defaultStudio } from './studio/model'
import { actionPose, useLines, usePackPresets } from './studio/runtime'
import { TtsSettings } from './voice/settings'
import { defaultTts } from './voice/tts'
import { useSpeech } from './voice/speech'
import { HousePanel, SettingsNavigation, SystemInfo, useHouseTabs } from './profiles/Settings'
import { CloseNotice } from './profiles/HouseClose'
import { FollowPrograms } from './profiles/FollowPrograms'
import { AddressSettings, useAddressPreferences } from './voice/AddressEntry'
import { useCompanion } from './work/companion'
import { MetricSettings } from './metrics/Settings'
import { Dashboard, useReview } from './work/Dashboard'
import { InspectionContext, useInspection } from './psychology/inspection'
import { reportPhase, type ReportPhase } from './psychology/phases'
import { useWork, WorkPanel, WorkTarget } from './work/WorkPanel'
import { FrameMeter } from './appearance/frameMeter'
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { isTauri } from '@tauri-apps/api/core'
import { DesktopLifeSettings } from './social/Settings'
import { useLifeSettings } from './social/useLife'
import { voiceApi } from './voice/api'
import { VoiceComponents } from './voice/components'
import { ChatPanel } from './panels/chat/ChatPanel'
import { QuotaPanel } from './panels/quota/QuotaPanel'
import { CardQuota, CardQuotaButton, type CardBalance } from './panels/quota/CardQuota'
import { useQuotaReminders } from './reminders/dispatch'
import { ReminderOverview, type Focus } from './reminders/Settings'
import { ReminderTarget } from './panels/quota/ReminderTarget'
import { usePublishQuota } from './panels/quota/petQuota'
import { useAccess } from './diagnostics/useAccess'
import { describe, useReactionDisplay, useReactions, type Reaction } from './pet/reactions'
import type { AttentionHost } from './pet/attention'
import { useTypingPulse } from './pet/typing'
import { ActionDemo, useDemoCast, useDemoLink } from './play/ActionDemo'
import type { PetId } from './preview/model'
import { Slingshot } from './play/Slingshot'
import { Gathering } from './play/Gathering'
import { DuetStage } from './play/DuetStage'
import { Welcome } from './play/Welcome'
import { CalendarProgram } from './calendar/Program'
import { startStory } from './play/story'
import { CalendarPanel } from './calendar/Calendar'
import { reminderTargets, useDiary, useReminders } from './calendar/runtime'
import { useTravel } from './travel/Travel'
import { usePaper } from './play/Paper'
import type { Desktop } from './desktop'
import { Diagnostics } from './diagnostics/Diagnostics'
import { useModelRetry } from './appearance/useModelRetry'
import { Fairy } from './appearance/Fairy'
import { useFollow } from './profiles/useFollow'
import { PreviewTimer, usePreviews, type CardPreview } from './preview/usePreview'
import { useWindows } from './preview/useWindows'
import { ConfigNotice, Editor } from './profiles/Editor'
import { GroupPanel } from './profiles/GroupPanel'
import { Roster } from './profiles/Roster'
import { appNames, petLabel, type Profile } from './profiles/model'
import { useProfiles } from './profiles/useProfiles'
import './profiles/editor.css'

export { FloatingPet } from './pet/FloatingPet'

const speaking: Reaction = { action: 'talking' }
const emptyStudio = defaultStudio()

function PetCard({ pet, label, remind, children, showAlerts, onWallet, cue, count, balance, listening, onToggle, onEdit, onChat, visible, busy, preview, effect, clear }: {
  remind: ReturnType<typeof useSpeech>['remind']
  children?: ReactNode
  cue?: import('./studio/scenes').Cue
  showAlerts: (target: HTMLElement | null) => void
  onWallet?: () => void
  balance?: CardBalance
  count: number
  effect?: Reaction
  listening: boolean
  clear: (id: PetId, effect: Reaction) => void
  onChat: () => void
  preview: CardPreview
  label: string
  pet: Profile
  onToggle?: () => void
  onEdit?: (page?: 'actions') => void
  visible: boolean
  busy: boolean
}) {
  const model = useModelRetry(pet.generation)
  const { state, pose, message } = preview
  const playing = state.sleeping || state.reaction || listening
  useReactionDisplay(pet, playing && effect?.action.startsWith('work-') ? undefined : effect, visible, clear)
  useEffect(() => {
    if (!effect?.alert?.voiceUntil || effect.alert.revision !== pet.revision) return
    const phrase = effect.alert.resource ? (effect.action === 'restored' ? '电脑资源读数已回落。' : '电脑资源读数持续超限。')
      : describe({ action: effect.action }).message
    return remind(pet, phrase, effect.alert.voiceUntil)
  }, [effect, remind, pet.id, pet.revision])
  const response = effect && !state.sleeping && !state.reaction ? describe(effect) : undefined
  const bubble = useRef<HTMLDivElement>(null)

  // The user may have scrolled all the way down to the quota controls.
  // Keep that one bubble in view without moving focus or scrolling the page.
  useLayoutEffect(() => {
    const node = bubble.current
    if (!node || !effect?.item || !response) return
    const meadow = node.parentElement!
    const position = () => {
      const box = meadow.getBoundingClientRect()
      const pinned = box.top + 47 < 0
      node.toggleAttribute('data-pinned', pinned)
      node.style.right = pinned ? (window.innerWidth - box.right + 9) + 'px' : ''
      node.style.maxWidth = pinned ? (box.width - 18) + 'px' : ''
    }
    position()
    window.addEventListener('scroll', position, { passive: true })
    window.addEventListener('resize', position)
    return () => {
      node.removeAttribute('data-pinned')
      node.style.right = node.style.maxWidth = ''
      window.removeEventListener('scroll', position)
      window.removeEventListener('resize', position)
    }
  }, [effect?.item, response?.message])
  const low = state.remaining <= 10
  usePublishQuota(pet, !!balance?.automatic && !!visible, balance?.view)
  const wallet = pet.runtime === 'dsh' && !balance?.automatic
  const muted = !pet.alerts && (state.reaction === 'low' || state.reaction === 'restored')
  const action = state.reaction === 'pet' ? 'touched' : muted ? undefined : state.reaction
  return (
    <article data-pet-id={pet.id} aria-label={label} className={'card ' + pet.appearance}>
      <PreviewTimer preview={preview} />
      <div className="meadow">
        <div className="identity">
          <h2 title={label}>{pet.name}</h2>
          {label !== pet.name && <small title={pet.id} className="owner-id">{label.slice(pet.name.length + 3)}</small>}
          <span className="app-name">{appNames[pet.runtime]}</span>
          <button className="edit" onClick={() => onEdit?.()} disabled={!onEdit} aria-label={'设置' + label}>设置</button>
        </div>
        <div className="sky" aria-hidden="true"><i /><i /><i /><i /></div>
        <button className="touch" aria-label={'打开' + label + '的对话'} title="双击打开对话"
          onClick={event => { if (!event.detail || event.detail === 2) onChat() }}>
          <Fairy target="home" instanceId={pet.id} {...model.display} packId={pet.packId} modelSettings={pet.modelSettings ?? undefined} appearance={pet.appearance}
            pose={listening ? 'listening' : cue ? actionPose(cue.action) : muted ? 'idle' : response?.pose ?? pose}
            action={listening ? 'listening' : cue?.action ?? response?.action ?? action} size={186}
            onPaint={listening ? undefined : cue?.paint} sourceId={listening ? undefined : cue?.sourceId} round={listening ? undefined : cue?.round} />
        </button>
        <div className="bubble" data-line={cue && true} title={cue?.message} ref={bubble} role="status" data-level={response && effect?.action}>
          {listening ? '聆听中…' : (cue ? cue.message : response?.message || (!muted && message))}
        </div>
      </div>
      <div className="controls">
        {model.prompt}
        {wallet && <div className="quota">
          <span>DeepSeek 钱包</span>
          <strong className="wallet-mode">{pet.dshBalance ? '手动查询' : '查询已关闭'}</strong>
        </div>}
        {!wallet && balance?.source && <CardQuota runtime={balance.source} {...balance} />}
        {!wallet && !balance && <div className={'quota' + (low ? ' low' : '')}>
          <span>模拟额度</span>
          <meter min="0" max="100" value={state.remaining} aria-label={pet.name + '模拟剩余额度'} />
          <strong>{state.remaining}%</strong>
        </div>}
        <div className="pet-links">
          <button className="summon" aria-label={label + '的动作'} aria-haspopup="dialog"
            onClick={() => onEdit?.('actions')} disabled={!onEdit}>动作</button>
          {wallet && onWallet && <button className="summon" aria-haspopup="dialog" onClick={onWallet} disabled={!onEdit}>钱包设置</button>}
          {!wallet && balance?.source && <CardQuotaButton show={showAlerts} runtime={balance.source} {...balance} />}
          <button className="summon" onClick={onChat} aria-label={'和' + label + '聊天'}>聊天</button>
          {onToggle && <button className="summon" disabled={busy} onClick={onToggle} aria-pressed={visible}>
            {count > 1 ? (visible ? '收起' : '召唤') + ' ' + count + ' 只' : visible ? '从桌面收起' : '召唤到桌面'}
          </button>}
        </div>
      </div>
      {children}
    </article>
  )
}

export function Workbench({ host, recording: externalRecording = false }: { host?: Desktop; recording?: boolean }) {
  const house = host?.solo ? undefined : host?.house
  const tabs = useHouseTabs(!!(house || host?.status || host?.follow || host?.life || (host && isTauri())))
  const away = tabs.active !== 'companions'
  const [receiving, setReceiving] = useState<PetId>()
  const recording = externalRecording || !!receiving
  useEffect(() => {
    if (!receiving || !window.BroadcastChannel) return
    try {
      const bus = openChannel('ai-fairy:recording:v1')
      bus.postMessage({ id: receiving, recording: true })
      return () => {
        bus.postMessage({ id: receiving, recording: false })
        bus.close()
      }
    } catch { /* The main dialog still identifies the recipient. */ }
  }, [receiving])
  const windows = useWindows(host)
  const follow = useFollow(host?.follow)
  const profiles = useProfiles(host?.profiles)
  const [duetOpen, setDuetOpen] = useState(false)
  const [story, setStory] = useState(0)
  const [section, selectSection] = useState<ConversationSection>('language')
  const [conversationPet, chooseConversationPet] = useState<PetId>()
  const focusShortcut = useRef(false)
  useLayoutEffect(() => {
    if (tabs.active === 'conversation' && focusShortcut.current) {
      focusShortcut.current = false
      document.getElementById('tab-chat-' + section)?.focus()
    }
  }, [tabs.active, section])
  const [editor, setEditor] = useState<{
    pet: Profile
    initialPage?: 'model' | 'voice' | 'work' | 'actions' | 'notices'
    actionJump?: number
    requested?: string
    reminderFocus?: Focus
  }>()
  const editing = editor?.pet
  const [studioOpen, setStudioOpen] = useState(false)
  const [partTarget, setPartTarget] = useState<PetId>()
  const [rosterOpen, setRosterOpen] = useState<'list' | 'import'>()
  const [rosterWizard, setRosterWizard] = useState(false)
  const [portraitOpen, setPortraitOpen] = useState(false)
  const [playPanel, setPlayPanel] = useState<'gather' | 'sling'>()
  const busy = windows.busy || profiles.saving
  const canEdit = !profiles.failed && !profiles.loading && profiles.snapshot.status === 'ready'
  const modelSettings = {
    snapshot: profiles.snapshot, save: profiles.saveChat, status: host?.profiles?.chatStatus,
    test: host?.profiles?.testChat, preview: !host, readOnly: !canEdit || (!!host && !host.profiles?.saveChat),
  }
  const roster = profiles.snapshot.pets
  const addressPrefs = useAddressPreferences(canEdit ? roster : undefined)
  const life = useLifeSettings(!!host?.life && !!host.profiles && canEdit, profiles.snapshot.rosterRevision)
  useTypingPulse(!recording && (host?.life ? life.typing : !!(host as AttentionHost | undefined)?.attention?.typing))
  const pets = roster.filter(p => p.enabled)
  const dsh = pets.filter(p => p.runtime === 'dsh')
  useEffect(() => {
    if (editing && !pets.some(p => p.id === editing.id)) setEditor(undefined)
  }, [pets, editing])
  const access = useAccess(host, pets)
  // Stay subscribed once per host. Never replace another editor's unsaved work.
  const openActions = useEffectEvent((id: PetId) => {
    if (!canEdit || profiles.saving || studioOpen || rosterWizard || access.focus || duetOpen || playPanel) return
    const pet = pets.find(p => p.id === id)
    if (!pet) return
    setEditor(previous => !previous ? { pet, initialPage: 'actions' }
      : previous.pet.id === id ? { ...previous, requested: undefined, actionJump: (previous.actionJump ?? 0) + 1 }
      : { ...previous, requested: petLabel(pet, pets) })
  })
  useEffect(() => {
    if (!host?.watchActions) return
    let live = true
    let dispose: (() => void) | undefined
    void host.watchActions(id => { if (live) openActions(id) })
      .then(off => { if (live) dispose = off; else off() }).catch(() => {})
    return () => { live = false; dispose?.() }
  }, [host])
  const [alertPet, selectAlertPet] = useState<PetId>()
  const [localQuiet, setQuiet] = useState(false)
  const quiet = host?.follow?.setQuiet ? !!follow.quiet : localQuiet
  const [localTts] = useState(defaultTts)
  const tts = profiles.snapshot.tts ?? localTts
  const speech = useSpeech(canEdit && !quiet && !follow.status?.fullscreen && !externalRecording,
    tts, access.targets, host?.tts)
  const speechVisible = tabs.active === 'conversation' && section === 'speech' && !editing && !access.focus
  const { current, chat, quota, clearQuota, clear } = useReactions()
  const work = useWork()
  const review = useReview({ pets, feeds: work.demo.feeds, offline: work.demo.offline, epochs: access.epochs, ready: canEdit })
  const thinking = Object.values(current).some(effect => effect?.action === 'thinking')
  const inspection = useInspection()
  const editingScene = !!editing || studioOpen
  const silenced = !canEdit || !!follow.status?.fullscreen || quiet || !!access.focus ||
    recording || thinking || rosterWizard
  const muted = silenced || editingScene
  const previews = usePreviews(pets)
  const occupied = pets.filter(({ id }) => {
    const { state } = previews[id]!
    return state.sleeping || state.reaction || !!current[id] || speech.speaking === id
  }).map(p => p.id)
  const demo = tabs.active === 'demo'
  const selection = useDemoCast(pets, demo && canEdit)
  const { cast } = selection
  const lifeConfig = life.value?.config
  const paused = !!lifeConfig && lifeConfig.pauseUntil * 1000 > Date.now()
  const hostPhase: ReportPhase | undefined = host?.life && canEdit && !quiet && !recording &&
    !follow.status?.fullscreen && !paused ? async (pet,kind,proof,allow) => {
      if (lifeConfig?.pets[pet.id]?.paused || previews[pet.id]?.state.sleeping ||
          kind.startsWith('work.') && (muted || busy || !windows.open.includes(pet.id))) return
      return reportPhase(pet,kind,proof,allow && !occupied.includes(pet.id))
    } : undefined
  const available = demo && !muted && !busy && !paused && !cast.some(p => lifeConfig?.pets[p.id]?.paused)
  const link = useDemoLink(cast, available, !!host, windows.open, cast.filter(p => paused || lifeConfig?.pets[p.id]?.paused).map(p => p.id))
  const demoDisabled = !available || link.hidden
  const local = usePreviews(demo && !link.hidden && !link.active ? pets : [])
  const stage = link.active ? previews : local
  const idle = (pet: Profile) => {
    if (link.active) return !occupied.includes(pet.id) && (!work.effects[pet.id] || !!work.demo.targets[pet.id])
    const state = local[pet.id]?.state
    return !state?.sleeping && !state?.reaction
  }
  const unavailable = !cast.every(idle)
  const paper = usePaper(cast.length === 2 ? cast : [], link.active ? windows.open : [],
    demoDisabled || duetOpen || !!playPanel || unavailable, link.active, [], !demoDisabled)
  const studio = profiles.snapshot.studio ?? emptyStudio
  const companion = useCompanion({
    life: life.value, open: windows.open.filter(id => pets.some(p => p.id === id)), occupied,
    muted: muted || busy || (link.active && !!paper.ball), effects: work.effects,
  })
  const blocked = pets.filter(({ id }) => {
    const { state } = previews[id]!
    return state.sleeping || (editingScene && lifeConfig?.pets[id]?.paused) ||
      (state.reaction && state.reaction !== 'pet') || current[id] || companion?.id === id || (work.effects[id] && !work.demo.targets[id]) || speech.speaking === id
  }).map(p => p.id)
  const playBlocked = demoDisabled || !!paper.ball
  useEffect(() => { if (playBlocked) setPlayPanel(undefined) }, [playBlocked])
  const players = {
    pets: cast.filter(idle),
    open: link.active ? windows.open : [], reduced: lifeConfig?.reduced, close: () => setPlayPanel(undefined),
  }
  const duetBlocked = playBlocked || !!playPanel || busy
  useEffect(() => { if (duetBlocked) setDuetOpen(false) }, [duetBlocked])
  const duetBusy = cast.filter(p => !idle(p) || (link.active && blocked.includes(p.id))).map(p => p.id)
  const packs = usePackPresets(pets, host?.studio)
  const diary = useDiary()
  const remindersReady = !windows.error && !life.failed && (!host?.life || !!lifeConfig)
  const performing = link.active && (!!paper.ball || !!playPanel || duetOpen)
  const page = inspection.page
  const observing = page && (studioOpen || editing?.id === page.id) ? page : null
  const lines = useLines({
    inspection: editingScene && !silenced && !performing && !paused && remindersReady ? observing : undefined,
    psychology:canEdit && !!host?.life && !!host.profiles,
    reminders: remindersReady ? reminderTargets(diary, life.value) : new Map(),
    presets: packs.presets,
    listRules: canEdit ? host?.profiles?.listRules : undefined,
    api: host?.studio, studio, pets, groups: profiles.snapshot.groups, open: windows.open, speech, tts, blocked,
    muted: muted || performing, busy: busy || profiles.loading || packs.loading,
  })
  useReminders({ diary, pets, remind: speech.remind, settings: life.value, celebrate: lines.celebrate, story: startStory,
    eligible: id => windows.open.includes(id) && !blocked.includes(id) && !occupied.includes(id) && !lines.cues[id],
    busy: !remindersReady || muted || busy || paused || !!paper.ball || !!playPanel || duetOpen || profiles.loading || packs.loading })
  const alertBlocked = pets.filter(({ id }) => {
    const preview = previews[id]?.state
    return !preview || preview.sleeping || preview.reaction || (current[id] && !current[id]?.alert) ||
      lines.cues[id] || speech.speaking === id || companion?.id === id ||
      (work.effects[id] && !work.demo.targets[id]) || lifeConfig?.pets[id]?.paused
  }).map(p => p.id)
  const alertsMuted = muted || paused || busy || !!paper.ball || !!playPanel || duetOpen
  const { routing, prefs, balances, receipts, cardView } = useQuotaReminders(canEdit ? host?.quota?.reminders : undefined, {
    pets, open: windows.open, busy: alertsMuted || !remindersReady, blocked: alertBlocked,
    account: access.account, show: quota, clear: clearQuota,
  })
  function balance(pet: Profile): CardBalance | undefined {
    if (!host) return
    const source = routing?.source(pet)
    return { automatic: !!host.quota?.reminders || !host.quota, available: !!source, source, view: source && cardView(pet, source) }
  }
  const center = { roster, prefs, views: balances, receipts, quiet, open: windows.open, settings: life.value,
    blocked: alertBlocked, diary, routing }
  const travel = useTravel({
    roster, roomHidden: away, open: windows.open, enabled: canEdit, desktop: !!host?.life, settings: life.value,
    busy: muted || busy || (link.active && (!!paper.ball || !!playPanel)), blocked: [...occupied, ...blocked, ...Object.keys(lines.cues)],
  })
  return (
    <main className="workbench">
      <header>
        <div className="brand"><i aria-hidden="true" /> AI Fairy</div>
        {windows.recall && <button className="recall" onClick={windows.recall}
          disabled={busy || !windows.open.length}>找回桌面精灵</button>}
        <div className="mode"><i /> {host ? '桌面版' : '本地体验'}</div>
      </header>
      <SettingsNavigation {...tabs} select={page => {
        if (page === 'conversation') selectSection('language')
        tabs.select(page)
      }} />
      {house && <CloseNotice api={house} />}
      <ConfigNotice {...profiles} />
      {away && !alertsMuted && pets.map(pet => {
        const effect = current[pet.id]
        return effect?.alert &&
          <p className="reminder-note" role="status" key={pet.id}>
            {petLabel(pet, pets)} · {describe({ action: effect.action, percent: effect.percent }).message}
          </p>
      })}
      {windows.error && <p className="error" role="alert">{windows.error}</p>}
      {follow.error && <p role="alert" className="error">{follow.error}</p>}
      <HousePanel id="companions" active={tabs.active}>
        <div className="intro">
          <h1>精灵小屋</h1>
          {!pets.length && canEdit && <p>{roster.length ? '精灵均已停用，可重新启用或创建。' : '还没有精灵，创建一只开始吧。'}</p>}
          {!!pets.length && !profiles.saveGroup && <p>在「动作演示」中试试单宠和多宠动作。</p>}
          {profiles.editRoster && <button className="group-control" aria-expanded={!!rosterOpen}
            aria-controls="fairy-roster" disabled={!canEdit || busy || recording}
            onClick={() => setRosterOpen(open => open ? undefined : 'list')}>{rosterOpen ? '收起名单' : '新建与管理精灵'}</button>}
          {!pets.length && !rosterOpen && profiles.editRoster && host?.studio && isTauri() &&
            <button className="group-control" aria-haspopup="dialog" disabled={!canEdit || busy || recording}
              onClick={() => setRosterOpen('import')}>导入 GLB / VRM 或角色包</button>}
          {host?.studio && host.profiles?.editStudio && <button className="group-control"
            aria-haspopup="dialog" disabled={!canEdit || busy || recording}
            onClick={() => setStudioOpen(true)}>精灵工作台</button>}
          {windows.showAll && <button className="group-control" disabled={!canEdit || busy || !pets.length}
            onClick={windows.showAll}>召唤全部</button>}
          {windows.hideAll && <button className="group-control" disabled={busy || !windows.open.length}
            title="收回桌面上的所有精灵，保留本次复制设置" onClick={windows.hideAll}>收回所有</button>}
        </div>
        <CoveredPreviews.Provider value={away || duetOpen || !!playPanel || studioOpen || portraitOpen || !!editing}>
          {canEdit && rosterOpen && profiles.editRoster && <Roster pets={roster} busy={busy}
            edit={profiles.editRoster} settings={pet => setEditor({ pet })} studio={host?.studio} preview={!host}
            startImport={rosterOpen === 'import'} onWizard={setRosterWizard} />}
        </CoveredPreviews.Provider>
        <CoveredPreviews.Provider value={away || duetOpen || !!playPanel || studioOpen || portraitOpen || !!editing || rosterWizard}>
          <section className="room" aria-label="我的精灵">
            {pets.map(pet => (
              <PetCard remind={speech.remind} showAlerts={target => { selectAlertPet(pet.id); tabs.showAlerts(target) }} label={petLabel(pet, pets)} key={pet.id + '/' + pet.generation} pet={pet}
                cue={lines.cues[pet.id] ?? travel.cue(pet.id)}
                balance={balance(pet)}
                listening={receiving === pet.id} preview={previews[pet.id]!}
                onChat={() => access.open(pet.id)} effect={speech.speaking === pet.id ? speaking : current[pet.id] ?? (muted ? undefined :
                  (work.demo.targets[pet.id] ? undefined : work.effects[pet.id]) ?? (companion?.id === pet.id ? companion.effect : undefined))} clear={clear}
                count={1 + (profiles.snapshot.groups?.[pet.id]?.copies.length ?? 0)}
                visible={windows.open.includes(pet.id)} busy={busy}
                onWallet={host?.profiles ? () => setEditor({ pet, initialPage: 'model' }) : undefined}
                onEdit={canEdit && !profiles.saving ? initialPage => setEditor({ pet, initialPage }) : undefined}
                onToggle={host && canEdit ? () => void windows.toggle(pet.id) : undefined}>
                <div className="card-secondary-links">
                  <button className="conversation-link" type="button" aria-label={petLabel(pet, pets) + '的对话与朗读'}
                    onClick={() => {
                      chooseConversationPet(pet.id)
                      selectSection('language')
                      focusShortcut.current = true
                      tabs.select('conversation')
                    }}>对话与朗读</button>
                  <ExportProgram api={host?.studio?.solo} item={pet} kind="pet" disabled={!canEdit || busy || recording} />
                </div>
                {canEdit && profiles.saveGroup && <GroupPanel pet={pet} label={petLabel(pet, pets)}
                  group={profiles.snapshot.groups?.[pet.id]} visible={windows.open.includes(pet.id)}
                  preview={!host} busy={busy || recording} save={profiles.saveGroup} summon={windows.summon} />}
              </PetCard>
            ))}
          </section>
          <footer>
            <span>{host ? '在「提醒设置」选择每只精灵的额度来源、开关和日历安排。' : '精灵卡片上的额度为模拟数据。'}</span>
            <span>{host ? '拖动精灵移动，悬停看额度，右键打开快捷菜单。' : '在桌面版中可以召唤独立小窗。'}</span>
          </footer>
        </CoveredPreviews.Provider>
      </HousePanel>
      <HousePanel id="demo" active={tabs.active}>
        {demo && !link.hidden && <CoveredPreviews.Provider value={duetOpen || !!playPanel || !!access.focus || !!editing}>
          <ActionDemo preferences={lifeConfig?.pets} pets={pets} selection={selection} link={link} previews={stage} paper={paper}
            cues={link.active ? lines.cues : {}} effects={link.active ? work.effects : {}} work={work.demo}
            onHead={id => { if (link.active) lines.trigger(id, 'head') }}
            disabled={demoDisabled || duetOpen || !!playPanel} unavailable={unavailable || !!duetBusy.length}
            reduced={lifeConfig?.reduced} preview={!host}
            open={(action, initial = 0) => {
              if (action === 'duet') { setStory(initial); setDuetOpen(true) }
              else setPlayPanel(action)
            }} />
          {Object.entries(local).map(([id, preview]) => <PreviewTimer key={id} preview={preview} />)}
        </CoveredPreviews.Provider>}
      </HousePanel>
      <HousePanel id="play" active={tabs.active}>
        {travel.panel}
        <CoveredPreviews.Provider value={tabs.active !== 'play' || duetOpen || !!playPanel || !!access.focus || !!editing}>
          {life.value && <DesktopLifeSettings pets={roster} value={life.value} save={life.save} pair={life.pair} refreshTimings={life.refresh} />}
          {host && isTauri() && <LiveSource pets={pets} />}
          {canEdit && <button type="button" className="calendar-link" onClick={() => {
            const calendar = document.querySelector<HTMLDetailsElement>('#alerts .calendar')
            if (calendar) calendar.open = true
            tabs.showAlerts(calendar?.querySelector('summary') ?? document.getElementById('calendar-heading'))
          }}>管理精灵日历与定时提醒</button>}
          {life.failed && <button type="button" onClick={() => void life.refresh()}>重试读取桌面互动</button>}
        </CoveredPreviews.Provider>
      </HousePanel>
      <HousePanel id="conversation" active={tabs.active} lazy>
        <Conversation section={section} select={selectSection} id={conversationPet} choose={chooseConversationPet}
          chat={profiles.snapshot.chat} tts={tts} pets={pets}
          edit={canEdit && !profiles.saving ? (pet, initialPage) => setEditor({ pet, initialPage }) : undefined}
          language={<>
            <ChatSettings defaultOpen={!access.diagnostics} settings={modelSettings} />
            <Diagnostics dsh={dsh.some(p => p.dshEnabled) && canEdit} running={follow.status?.running} focus={access.diagnostics}
              onProbe={access.probe} onSourceChange={access.resetSource} verified={access.enabled}
              quotaHints={{
                codex: !balances.codex?.error && balances.codex?.snapshot?.items.length ? { observedAt: balances.codex.snapshot.observedAt } : undefined,
                antigravity: !balances.antigravity?.error && balances.antigravity?.snapshot?.items.length ? { observedAt: balances.antigravity.snapshot.observedAt } : undefined,
                dsh: !balances.dsh?.error && balances.dsh?.snapshot?.items.length ? { observedAt: balances.dsh.snapshot.observedAt } : undefined,
              }} />
          </>}
          speech={<TtsSettings defaultOpen visible={speechVisible} config={tts} pets={profiles.snapshot.pets} api={host?.tts} speech={speech}
            save={profiles.saveTts} readOnly={!canEdit || (!!host && !host.profiles?.saveTts)} />}
          input={<>
            <p>在对话框按住说话，松开后核对文字再发送。点名时先说精灵昵称或别名。</p>
            {host && voiceApi ? <AddressSettings preferences={addressPrefs} />
              : <p>语音输入需要桌面版、可用麦克风和离线转写组件。</p>}
            {host && isTauri() && <VoiceComponents />}
          </>} />
      </HousePanel>
      <HousePanel id="work" active={tabs.active} lazy>
        {canEdit ? <Dashboard pets={pets} feeds={work.demo.feeds} offline={work.demo.offline} review={review}
          visible={tabs.active === 'work' && !editing} edit={pet => setEditor({ pet, initialPage: 'work' })} />
          : <p>精灵配置暂不可用。</p>}
      </HousePanel>
      <HousePanel id="alerts" active={tabs.active}>
        <QuotaPanel overview={canEdit && <ReminderOverview center={center}
          onOpenMetrics={tabs.general ? () => tabs.select('general') : undefined}
          edit={(pet, reminderFocus) => setEditor({ pet, initialPage: 'notices', reminderFocus })} />}
          target={canEdit && <ReminderTarget center={center} pets={pets} routing={routing} selected={alertPet}
          select={selectAlertPet} save={profiles.save} saving={profiles.saving} views={balances} />}
          routing={routing} views={balances} pets={pets}
          quiet={quiet} onQuiet={host?.follow?.setQuiet ? follow.setQuiet : setQuiet} />
        <h2 className="calendar-heading" id="calendar-heading" tabIndex={-1}>日历与定时提醒</h2>
        <CoveredPreviews.Provider value={tabs.active !== 'alerts' || !!editing || !!access.focus}>
          {canEdit && <CalendarPanel diary={diary} pets={roster} settings={life.value}
            program={(plan, close) => <CalendarProgram plan={plan} pets={pets} close={close} />} />}
        </CoveredPreviews.Provider>
      </HousePanel>
      {tabs.general && <HousePanel id="general" active={tabs.active}>
        {host?.follow && (
          <div className="startup">
            <label><input type="checkbox" checked={follow.status?.autostart === true}
              disabled={follow.busy || follow.status?.autostart == null}
              onChange={e => void follow.setAutostart(e.target.checked)} />登录系统时启动 AI精灵</label>
            <span>{follow.status?.autostart == null ? '暂时无法读取登录启动设置'
              : follow.status.fullscreen ? '全屏期间暂时收起' : '在每只精灵的设置中单独开启关联启动'}</span>
          </div>
        )}
        {host?.follow?.setExecutable && <FollowPrograms follow={follow} />}
        {host && (host.status || house) && <SystemInfo host={host} house={tabs.visitedGeneral ? house : undefined} />}
        {host && isTauri() && tabs.active === 'general' && <MetricSettings />}
        {host && isTauri() && <FrameMeter pets={pets} open={windows.open} />}
      </HousePanel>}
      {canEdit && <WorkPanel reportPhase={hostPhase} demo={work.demo} pets={pets} epochs={access.epochs} change={work.change} target={work.target} />}
      {duetOpen && !duetBlocked && <DuetStage player={link.player} notices={link.notices} pets={cast} occupied={duetBusy} initial={story}
        reduced={!!lifeConfig?.reduced} close={() => setDuetOpen(false)} />}
      {host?.welcome && canEdit && !profiles.snapshot.rosterRevision && !!pets.length && <Welcome pets={pets}
        follow={follow} save={profiles.save} />}
      <CoveredPreviews.Provider value={duetOpen || !!playPanel || studioOpen || !!editing || rosterWizard}>
        <ChatPanel onPortraitOpen={setPortraitOpen} reportPhase={hostPhase} addressPrefs={addressPrefs} configure={canEdit ? id => {
          const pet = pets.find(p => p.id === id)
          if (pet) { access.close(); setEditor({ pet, initialPage: 'model' }) }
        } : undefined} modelSettings={modelSettings} speech={speech} revoked={access.revoked} notices={access.notices} onRecording={setReceiving}
          voice={host && canEdit && !externalRecording ? voiceApi : undefined}
          quiet={quiet || !!follow.status?.fullscreen || externalRecording}
          pets={access.targets} focus={access.focus} onClose={access.close} onSelect={access.open}
          api={host?.chat} epochs={access.epochs} enabled={canEdit ? access.enabled : undefined} onActivity={chat}
          diagnose={host?.openOfficial ? runtime => {
            selectSection('language')
            tabs.select('conversation')
            access.diagnose(runtime)
          } : undefined} openOfficial={host?.openOfficial} />
      </CoveredPreviews.Provider>
      {!playBlocked && playPanel === 'sling' && <Slingshot {...players} />}
      {!playBlocked && playPanel === 'gather' && <Gathering {...players} />}
      <InspectionContext.Provider value={inspection.observe}>
        {studioOpen && <FairyStudio create={profiles.create} studio={studio} pets={pets} api={host?.studio}
          initialPartPet={partTarget} chat={profiles.snapshot.chat} saveProfile={host?.profiles && canEdit ? profiles.save : undefined}
          tts={tts} ttsApi={host?.tts} speech={speech} edit={profiles.editStudio}
          summon={windows.summon} close={() => { setPartTarget(undefined); setStudioOpen(false) }} />}
        {editing && <Editor key={editing.id} original={editing} initialPage={editor.initialPage}
          actionJump={editor.actionJump} requested={editor.requested}
          life={host?.life && host.profiles ? life : undefined} modelSettings={modelSettings} tts={tts} speech={speech} ttsApi={host?.tts}
          group={profiles.snapshot.groups?.[editing.id]} canScaleGroups={!!profiles.saveGroup} persistent={!!host?.profiles}
          workTarget={canEdit && <WorkTarget id={editing.id} setTarget={work.setTarget} />}
          reminders={center} reminderFocus={editor.reminderFocus}
          routing={routing} quota={host?.quota} walletEpoch={access.quotaEpochs.dsh}
          addressPrefs={addressPrefs}
          studio={host?.studio && host.profiles?.editStudio ?
            { api: host.studio, studio, edit: profiles.editStudio, presets: packs.presets } : undefined}
          onOpenParts={host?.studio && host.profiles?.editStudio && canEdit ? () => {
            setEditor(undefined)
            setPartTarget(editing.id)
            setStudioOpen(true)
          } : undefined}
          onClose={() => setEditor(undefined)} onSave={profiles.save} />}
      </InspectionContext.Provider>
    </main>
  )
}
