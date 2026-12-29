import { ChatSettings } from './panels/chat/settings'
import { CoveredPreviews } from './appearance/previewVisibility'
import { FairyStudio } from './studio/Workbench'
import type { StudioApi } from './studio/model'
import type { Behavior } from './wardrobe/Preview'
import { defaultStudio } from './studio/model'
import { actionPose, useLines } from './studio/runtime'
import { TtsSettings } from './voice/settings'
import { defaultTts } from './voice/tts'
import { useSpeech } from './voice/speech'
import { HousePanel, SettingsNavigation, SystemInfo, useHouseTabs } from './profiles/Settings'
import { DshPanel } from './diagnostics/DshPanel'
import { useCompanion } from './work/companion'
import { useWork, WorkPanel } from './work/WorkPanel'
import { FrameMeter } from './appearance/frameMeter'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { isTauri, invoke } from '@tauri-apps/api/core'
import { DesktopLifeSettings } from './social/Settings'
import { useLifeSettings } from './social/useLife'
import { voiceApi } from './voice/api'
import { VoiceComponents } from './voice/components'
import { ChatPanel } from './panels/chat/ChatPanel'
import { QuotaPanel } from './panels/quota/QuotaPanel'
import { CardQuota, CardQuotaButton, type CardBalance } from './panels/quota/CardQuota'
import { useRouting } from './panels/quota/routing'
import { usePublishQuota } from './panels/quota/petQuota'
import type { SourceId } from './quota/api'
import type { View } from './quota/monitor'
import { useAccess } from './diagnostics/useAccess'
import { describe, useReactionDisplay, useReactions, type Reaction } from './pet/reactions'
import type { AttentionHost } from './pet/attention'
import { useTypingPulse } from './pet/typing'
import { zoneAt } from './pet/gesture'
import type { PetId } from './preview/model'
import { Slingshot } from './play/Slingshot'
import { Gathering } from './play/Gathering'
import { DuetStage } from './play/DuetStage'
import { Welcome } from './play/Welcome'
import { useTravel } from './travel/Travel'
import { usePaper } from './play/Paper'
import type { Desktop } from './desktop'
import { Diagnostics } from './diagnostics/Diagnostics'
import { useModelRetry } from './appearance/useModelRetry'
import { Fairy } from './appearance/Fairy'
import { useFollow } from './profiles/useFollow'
import { usePreviews, type CardPreview } from './preview/usePreview'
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

function usePackPresets(pets: Profile[], api?: StudioApi) {
  const key = [...new Set(pets.flatMap(pet => pet.packId ? [pet.packId] : []))].sort().join('/')
  const [saved, set] = useState<{ key: string; presets: Record<string, Behavior | undefined> }>()
  useEffect(() => {
    if (!api || !key) return
    let live = true
    void api.listPacks().then(packs => {
      if (live) set({ key, presets: Object.fromEntries(packs.map(p => [p.packId, p.behavior])) })
    }).catch(() => { if (live) set({ key, presets: {} }) })
    return () => { live = false }
  }, [api, key])
  return { presets: saved?.key === key ? saved.presets : undefined, loading: !!api && !!key && saved?.key !== key }
}

function PetCard({ pet, label, showAlerts, cue, onHead, count, balance, listening, onToggle, onEdit, onChat, visible, busy, preview, paper, effect, clear }: {
  cue?: { message: string; action: string }
  showAlerts: (target: HTMLElement | null) => void
  onHead: () => void
  balance?: CardBalance
  count: number
  effect?: Reaction
  listening: boolean
  clear: (id: PetId, effect: Reaction) => void
  onChat: () => void
  preview: CardPreview
  label: string
  paper: string
  pet: Profile
  onToggle?: () => void
  onEdit?: () => void
  visible: boolean
  busy: boolean
}) {
  const model = useModelRetry(pet.generation)
  const { state, send, pose, message } = preview
  const dispatch = useRef(send)
  dispatch.current = send
  useEffect(() => {
    if (!state.reaction || state.sleeping) return
    const id = window.setTimeout(() => dispatch.current({ type: 'settle' }), 2200)
    return () => window.clearTimeout(id)
  }, [state])
  const playing = paper || state.sleeping || state.reaction || listening
  useReactionDisplay(pet, playing && effect?.action.startsWith('work-') ? undefined : effect, visible, clear)
  const response = effect && !paper && !state.sleeping && !state.reaction ? describe(effect) : undefined
  const body = useRef(false)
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
  const showWallet = () => {
    const details = document.getElementById('dsh-options-' + pet.id) as HTMLDetailsElement | null
    if (!details) return
    details.open = true
    showAlerts(details.querySelector('summary'))
  }
  const petHead = () => {
    send({ type: 'pet' })
    if (!state.sleeping) onHead()
  }
  const muted = !pet.alerts && (state.reaction === 'low' || state.reaction === 'restored')
  const action = state.reaction === 'pet' ? 'touched' : muted ? undefined : state.reaction
  return (
    <article data-pet-id={pet.id} aria-label={label} className={'card ' + pet.appearance}>
      <div className="meadow">
        <div className="identity">
          <h2 title={label}>{pet.name}</h2>
          {label !== pet.name && <small title={pet.id} className="owner-id">{label.slice(pet.name.length + 3)}</small>}
          <span className="app-name">{appNames[pet.runtime]}</span>
          <button className="edit" onClick={onEdit} disabled={!onEdit} aria-label={'设置' + label}>设置</button>
        </div>
        <div className="sky" aria-hidden="true"><i /><i /><i /><i /></div>
        <button className="touch" aria-label={'摸摸' + label + '的头'}
          title="摸摸头，双击身体打开对话" onClick={event => {
            const canvas = event.currentTarget.querySelector('canvas')
            const zone = event.detail && canvas ? zoneAt(canvas, event.clientX, event.clientY) : 'head'
            if (event.detail === 2 && body.current && zone === 'body') onChat()
            body.current = event.detail === 1 && zone === 'body'
            if (zone === 'head') petHead()
          }}>
          <Fairy target="home" instanceId={pet.id} {...model.display} packId={pet.packId} modelSettings={pet.modelSettings ?? undefined} appearance={pet.appearance}
            pose={listening ? 'listening' : paper ? 'happy' : cue ? actionPose(cue.action) : muted ? 'idle' : response?.pose ?? pose}
            action={listening ? 'listening' : paper ? 'playing' : cue?.action ?? response?.action ?? action} size={186} />
        </button>
        <div className="bubble" data-line={cue && true} title={cue?.message} ref={bubble} role="status" data-level={response && effect?.action}>
          {listening ? '聆听中…' : paper || (cue ? cue.message : response?.message || (!muted && message))}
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
        <div className="actions">
          <button onClick={petHead}>摸摸头</button>
          <button onClick={() => send({ type: 'nap' })}>{state.sleeping ? '叫醒' : '打个盹'}</button>
          {wallet && <button aria-controls={'dsh-options-' + pet.id} onClick={showWallet}>钱包设置</button>}
          {!wallet && balance?.source && <CardQuotaButton show={showAlerts} runtime={balance.source} {...balance} />}
          {!wallet && !balance && <button onClick={() => send({ type: 'sample', remaining: low ? 85 : 8 })}>
            {low ? '恢复额度' : '模拟低额'}
          </button>}
        </div>
        <div className="pet-links">
          <button className="summon" onClick={onChat} aria-label={'和' + label + '聊天'}>聊天</button>
          {onToggle && <button className="summon" disabled={busy} onClick={onToggle} aria-pressed={visible}>
            {count > 1 ? (visible ? '收起' : '召唤') + ' ' + count + ' 只' : visible ? '从桌面收起' : '召唤到桌面'}
          </button>}
        </div>
      </div>
    </article>
  )
}

export function Workbench({ host, recording: externalRecording = false }: { host?: Desktop; recording?: boolean }) {
  const tabs = useHouseTabs(!!(host?.status || host?.follow || host?.life || (host && isTauri())))
  const away = tabs.active !== 'companions'
  const [receiving, setReceiving] = useState<PetId>()
  const recording = externalRecording || !!receiving
  useEffect(() => {
    if (!receiving || !window.BroadcastChannel) return
    try {
      const bus = new BroadcastChannel('ai-fairy:recording:v1')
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
  const [editing, setEditing] = useState<Profile>()
  const [studioOpen, setStudioOpen] = useState(false)
  const [rosterOpen, setRosterOpen] = useState<'list' | 'import'>()
  const [rosterWizard, setRosterWizard] = useState(false)
  const [playPanel, setPlayPanel] = useState<'gather' | 'sling'>()
  const [groupsOpen, setGroupsOpen] = useState(false)
  const busy = windows.busy || profiles.saving
  const canEdit = !profiles.failed && !profiles.loading && profiles.snapshot.status === 'ready'
  const modelSettings = {
    snapshot: profiles.snapshot, save: profiles.saveChat, status: host?.profiles?.chatStatus,
    test: host?.profiles?.testChat, preview: !host, readOnly: !canEdit || (!!host && !host.profiles?.saveChat),
  }
  const roster = profiles.snapshot.pets
  const life = useLifeSettings(!!host?.life && !!host.profiles && canEdit, profiles.snapshot.rosterRevision)
  useTypingPulse(!recording && (host?.life ? life.typing : !!(host as AttentionHost | undefined)?.attention?.typing))
  const pets = roster.filter(p => p.enabled)
  const dsh = pets.filter(p => p.runtime === 'dsh')
  useEffect(() => {
    if (editing && !pets.some(p => p.id === editing.id)) setEditing(undefined)
  }, [pets, editing])
  const access = useAccess(host, pets)
  const [balances, setBalances] = useState<Partial<Record<SourceId, View>>>({})
  const routing = useRouting(host?.quota, pets, canEdit, windows.open, access.quotaEpochs, roster)
  const assigned = (pet: Profile) => routing ? routing.source(pet)
    : pet.runtime === 'unbound' || pet.runtime === 'dsh' ? undefined : pet.runtime
  function balance(pet: Profile): CardBalance | undefined {
    if (!host) return
    const source = assigned(pet)
    return { automatic: !!routing || !host.quota, available: !!source && !!host.quota,
      source, view: source && balances[source] }
  }
  const [localQuiet, setQuiet] = useState(false)
  const quiet = host?.follow?.setQuiet ? !!follow.quiet : localQuiet
  const [localTts] = useState(defaultTts)
  const tts = profiles.snapshot.tts ?? localTts
  const speech = useSpeech(canEdit && !quiet && !follow.status?.fullscreen && !externalRecording,
    tts, access.targets, host?.tts)
  useEffect(() => {
    if (tabs.active === 'voice') return speech.stopPreview
  }, [tabs.active, speech.stopPreview])
  const { current, chat, quota, clear } = useReactions()
  function clearAlert(runtime: SourceId) {
    for (const pet of pets) {
      const effect = current[pet.id]
      if (assigned(pet) === runtime && effect?.item) clear(pet.id, effect)
    }
  }
  const work = useWork()
  const thinking = Object.values(current).some(effect => effect?.action === 'thinking')
  const muted = !canEdit || !!follow.status?.fullscreen || quiet || !!editing || !!access.focus ||
    recording || thinking || studioOpen || rosterWizard
  useEffect(() => {
    for (const pet of pets) {
      const effect = current[pet.id]
      if (effect?.item && (muted || !pet.alerts)) clear(pet.id, effect)
    }
  }, [muted, pets, current, clear])
  const previews = usePreviews(pets)
  const occupied = pets.filter(({ id }) => {
    const { state } = previews[id]!
    return state.sleeping || state.reaction || !!current[id] || speech.speaking === id
  }).map(p => p.id)
  const paper = usePaper(pets, windows.open,
    away || duetOpen || !!playPanel || studioOpen || rosterWizard || !!editing || busy || profiles.loading || !!access.focus || recording, !!host, occupied)
  const studio = profiles.snapshot.studio ?? emptyStudio
  const companion = useCompanion({
    life: life.value, open: windows.open.filter(id => pets.some(p => p.id === id)), occupied,
    muted: muted || busy || !!paper.ball, effects: work.effects,
  })
  const blocked = pets.filter(({ id }) => {
    const { state } = previews[id]!
    return state.sleeping || (state.reaction && state.reaction !== 'pet') || current[id] || companion?.id === id || work.effects[id] || speech.speaking === id
  }).map(p => p.id)
  const lifeConfig = life.value?.config
  const playBlocked = muted || !!paper.ball || (!!lifeConfig && lifeConfig.pauseUntil * 1000 > Date.now())
  useEffect(() => { if (playBlocked) setPlayPanel(undefined) }, [playBlocked])
  const players = {
    pets: pets.filter(p => !occupied.includes(p.id) && !work.effects[p.id] && !lifeConfig?.pets[p.id]?.paused),
    open: windows.open, reduced: lifeConfig?.reduced, close: () => setPlayPanel(undefined),
  }
  const duetBlocked = playBlocked || !!playPanel || busy
  useEffect(() => { if (duetBlocked) setDuetOpen(false) }, [duetBlocked])
  const duetBusy = pets.filter(p => blocked.includes(p.id) || lifeConfig?.pets[p.id]?.paused).map(p => p.id)
  const packs = usePackPresets(pets, host?.studio)
  const lines = useLines({
    presets: packs.presets,
    api: host?.studio, studio, pets, open: windows.open, speech, tts, blocked,
    muted: muted || !!paper.ball || !!playPanel || duetOpen, busy: busy || profiles.loading || packs.loading,
  })
  const travel = useTravel({
    roster, roomHidden: away, open: windows.open, enabled: canEdit, desktop: !!host?.life, settings: life.value,
    busy: muted || busy || !!paper.ball || !!playPanel, blocked: [...occupied, ...blocked, ...Object.keys(lines.cues)],
  })
  return (
    <main className="workbench">
      <header>
        <div className="brand"><i aria-hidden="true" /> AI Fairy</div>
        {windows.recall && <button className="recall" onClick={windows.recall}
          disabled={busy || !windows.open.length}>找回桌面精灵</button>}
        <div className="mode"><i /> {host ? '桌面版' : '本地体验'}</div>
      </header>
      <SettingsNavigation {...tabs} />
      <ConfigNotice {...profiles} />
      {windows.error && <p className="error" role="alert">{windows.error}</p>}
      {follow.error && <p role="alert" className="error">{follow.error}</p>}
      <HousePanel id="companions" active={tabs.active}>
        <div className="intro">
          <h1>精灵小屋</h1>
          {!pets.length && canEdit && <p>{roster.length ? '精灵均已停用，可重新启用或创建。' : '还没有精灵，创建一只开始吧。'}</p>}
          {!!pets.length && !profiles.saveGroup && <p>摸摸头，或让两只精灵一起玩。</p>}
          {profiles.editRoster && <button className="group-control" aria-expanded={!!rosterOpen}
            aria-controls="fairy-roster" disabled={!canEdit || busy || recording}
            onClick={() => setRosterOpen(open => open ? undefined : 'list')}>{rosterOpen ? '收起名单' : '新建与管理精灵'}</button>}
          {!pets.length && !rosterOpen && profiles.editRoster && host?.studio && isTauri() &&
            <button className="group-control" aria-haspopup="dialog" disabled={!canEdit || busy || recording}
              onClick={() => setRosterOpen('import')}>导入 GLB / VRM 或角色包</button>}
          {paper.button}
          {host?.studio && host.profiles?.editStudio && <button className="group-control"
            aria-haspopup="dialog" disabled={!canEdit || busy || recording}
            onClick={() => setStudioOpen(true)}>精灵工作台</button>}
          {!!pets.length && profiles.saveGroup && <button className="group-control" aria-expanded={groupsOpen}
            aria-controls="fairy-groups" disabled={!canEdit || busy}
            title="临时分身与大小" onClick={() => setGroupsOpen(open => !open)}><span>临时分身 · </span>复制与大小</button>}
          {windows.showAll && <button className="group-control" disabled={!canEdit || busy || !pets.length}
            onClick={windows.showAll}>召唤全部</button>}
          {windows.hideAll && <button className="group-control" disabled={busy || !windows.open.length}
            title="收回桌面上的所有精灵，保留本次复制设置" onClick={windows.hideAll}>收回所有</button>}
        </div>
        <CoveredPreviews.Provider value={away || duetOpen || !!playPanel || studioOpen || !!editing}>
          {canEdit && rosterOpen && profiles.editRoster && <Roster pets={roster} busy={busy}
            edit={profiles.editRoster} settings={setEditing} studio={host?.studio} preview={!host}
            startImport={rosterOpen === 'import'} onWizard={setRosterWizard} />}
        </CoveredPreviews.Provider>
        <CoveredPreviews.Provider value={away || duetOpen || !!playPanel || studioOpen || !!editing || rosterWizard}>
          {canEdit && profiles.saveGroup && groupsOpen && <GroupPanel pets={pets} groups={profiles.snapshot.groups}
            open={windows.open} busy={busy} save={profiles.saveGroup} summon={windows.summon} />}
          <section className="room" aria-label="我的精灵">
            {pets.map(pet => (
              <PetCard showAlerts={tabs.showAlerts} label={petLabel(pet, pets)} key={pet.id + '/' + pet.generation} pet={pet}
                cue={lines.cues[pet.id] ?? travel.cue(pet.id)} onHead={() => lines.trigger(pet.id, 'head')}
                balance={balance(pet)}
                listening={receiving === pet.id} preview={previews[pet.id]!} paper={paper.cue(pet.id)}
                onChat={() => access.open(pet.id)} effect={speech.speaking === pet.id ? speaking : current[pet.id] ?? (muted ? undefined :
                  work.effects[pet.id] ?? (companion?.id === pet.id ? companion.effect : undefined))} clear={clear}
                count={1 + (profiles.snapshot.groups?.[pet.id]?.copies.length ?? 0)}
                visible={windows.open.includes(pet.id)} busy={busy}
                onEdit={canEdit && !profiles.saving ? () => setEditing(pet) : undefined}
                onToggle={host && canEdit ? () => void windows.toggle(pet.id) : undefined} />
            ))}
            {paper.ball}
          </section>
          <footer>
            <span>{host ? '可用额度会自动显示，来源可在「提醒与状态」中调整。' : '精灵卡片上的额度为模拟数据。'}</span>
            <span>{host ? '拖动精灵移动，悬停看额度，右键打开快捷菜单。' : '在桌面版中可以召唤独立小窗。'}</span>
          </footer>
        </CoveredPreviews.Provider>
      </HousePanel>
      <HousePanel id="play" active={tabs.active}>
        <div className="house-activities">
          <h2>一起玩</h2>
          {!pets.length && <p>先在「我的精灵」启用一只精灵。</p>}
          {!!pets.length && <button className="group-control" aria-haspopup="dialog"
            disabled={playBlocked || busy} onClick={() => setPlayPanel('sling')}>抛纸团</button>}
          {!!pets.length && <button className="group-control" aria-haspopup="dialog"
            disabled={playBlocked || busy} onClick={() => setPlayPanel('gather')}>叫大家过来</button>}
          {pets.length >= 2 && <button className="group-control" aria-haspopup="dialog"
            disabled={duetBlocked || pets.length - duetBusy.length < 2}
            onClick={() => setDuetOpen(true)}>双宠小剧场</button>}
        </div>
        {travel.panel}
        <CoveredPreviews.Provider value={tabs.active !== 'play' || duetOpen || !!playPanel || !!access.focus || !!editing}>
          {life.value && <DesktopLifeSettings pets={roster} value={life.value} save={life.save} pair={life.pair} />}
          {life.failed && <button type="button" onClick={() => void life.refresh()}>重试读取桌面互动</button>}
        </CoveredPreviews.Provider>
      </HousePanel>
      <HousePanel id="conversation" active={tabs.active} lazy>
        <ChatSettings defaultOpen={!access.diagnostics} settings={modelSettings} />
        <Diagnostics dsh={dsh.some(p => p.dshEnabled) && canEdit} running={follow.status?.running} focus={access.diagnostics} onProbe={access.probe} onSourceChange={access.resetSource} verified={access.enabled} />
      </HousePanel>
      <HousePanel id="voice" active={tabs.active} lazy>
        <TtsSettings defaultOpen config={tts} pets={profiles.snapshot.pets} api={host?.tts} speech={speech}
          save={profiles.saveTts} readOnly={!canEdit || (!!host && !host.profiles?.saveTts)} />
        {host && isTauri() && <VoiceComponents />}
      </HousePanel>
      <HousePanel id="alerts" active={tabs.active}>
        <QuotaPanel routing={routing} loading={profiles.loading} pets={routing ? pets : pets.filter(p => p.runtime !== 'dsh')} epochs={access.quotaEpochs} api={host?.quota} muted={muted}
          quiet={quiet} onQuiet={host?.follow?.setQuiet ? follow.setQuiet : setQuiet}
          onView={(runtime, view) => {
            setBalances(old => ({ ...old, [runtime]: view }))
            if (!view || view.error) clearAlert(runtime)
          }}
          onAccount={(runtime, ref) => {
            clearAlert(runtime)
            access.account(runtime, ref)
          }}
          onAlert={(id, level, item) => {
            const preview = previews[id]?.state
            if (!preview || muted || document.hidden || document.querySelector('dialog[open]') ||
              paper.ball || preview.sleeping || preview.reaction) return false
            quota(id, level, item)
            return true
          }} />
        {canEdit && <WorkPanel pets={pets} epochs={access.epochs} change={work.change} />}
        {host && canEdit && dsh.map(p => <DshPanel key={p.id + '/' + access.quotaEpochs.dsh}
          label={petLabel(p, pets)} profile={p} save={profiles.save} api={host.quota} />)}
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
        {host?.status && <SystemInfo host={host} />}
        {host?.life && <div className="startup">
          <span>启用互动且有精灵出场时，关闭小屋会保留桌面精灵。</span>
          <button type="button" onClick={() => {
            if (window.confirm('收起精灵并完全退出 AI 精灵？')) void invoke('quit_fairy')
          }}>完全退出</button>
        </div>}
        {host && isTauri() && <FrameMeter pets={pets} open={windows.open} />}
      </HousePanel>}
      {duetOpen && !duetBlocked && <DuetStage pets={pets} occupied={duetBusy}
        reduced={!!lifeConfig?.reduced} close={() => setDuetOpen(false)} />}
      {host?.welcome && canEdit && !profiles.snapshot.rosterRevision && !!pets.length && <Welcome pets={pets}
        follow={follow} save={profiles.save} />}
      <CoveredPreviews.Provider value={duetOpen || !!playPanel || studioOpen || !!editing || rosterWizard}>
        <ChatPanel configure={canEdit ? id => {
          const pet = pets.find(p => p.id === id)
          if (pet) { access.close(); setEditing(pet) }
        } : undefined} modelSettings={modelSettings} speech={speech} revoked={access.revoked} notices={access.notices} onRecording={setReceiving}
          voice={host && canEdit && !externalRecording ? voiceApi : undefined}
          quiet={quiet || !!follow.status?.fullscreen || externalRecording}
          pets={access.targets} focus={access.focus} onClose={access.close} onSelect={access.open}
          api={host?.chat} epochs={access.epochs} enabled={canEdit ? access.enabled : undefined} onActivity={chat}
          diagnose={host?.openOfficial ? runtime => {
            tabs.select('conversation')
            access.diagnose(runtime)
          } : undefined} openOfficial={host?.openOfficial} />
      </CoveredPreviews.Provider>
      {!playBlocked && playPanel === 'sling' && <Slingshot {...players} />}
      {!playBlocked && playPanel === 'gather' && <Gathering {...players} />}
      {studioOpen && <FairyStudio create={profiles.create} patch={profiles.patch} studio={studio} pets={pets} api={host?.studio}
        tts={tts} ttsApi={host?.tts} speech={speech} edit={profiles.editStudio}
        summon={windows.summon} close={() => setStudioOpen(false)} />}
      {editing && <Editor original={editing} modelSettings={modelSettings} tts={tts} speech={speech} ttsApi={host?.tts}
        grouped={!!profiles.snapshot.groups?.[editing.id]?.copies.length} persistent={!!host?.profiles}
        custom={follow.status?.custom} onExecutable={host?.follow?.setExecutable ? follow.setExecutable : undefined}
        onClose={() => setEditing(undefined)} onSave={profiles.save} />}
    </main>
  )
}
