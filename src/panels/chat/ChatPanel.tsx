import { chatEdges } from './phaseEvents'
import type { ReportPhase } from '../../psychology/phases'
import { Portrait } from './Portrait'
import { useReplyStage, type ReplyStage } from './ReplyStage'
import type { CatalogSnapshot } from '../../appearance/catalog'
import { Review, type MemoryUse } from './memory/Review'
import { SentimentReview } from './SentimentReview'
import { destination, TargetNotice, type Destination } from './Target'
import type { ModelSettings } from './settings/model'
import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { isBuiltin, type Builtin, type PetId } from '../../preview/model'
import { appNames, petLabel, type Profile } from '../../profiles/model'
import { Fairy } from '../../appearance/Fairy'
import { createDemo, type ChatApi, type ChatTarget } from './api'
import { readable, tooLong, useConversation, type Turn } from './useConversation'
import { History } from './History'
import type { VoiceApi } from '../../voice/api'
import { useMicrophone, type Microphone } from '../../voice/useMicrophone'
import { useSpeech, type Speech } from '../../voice/speech'
import { AddressDraft, AddressEntry, useAddressing, type AddressPreferences } from '../../voice/AddressEntry'
import { VoiceButton, VoiceStatus } from '../../voice/VoiceControls'
import './chat.css'

interface Focus { petId: PetId; serial: number }
export type ChatActivity = 'thinking' | 'done' | 'failed' | 'clear'

interface Controls {
  reportPhase?: ReportPhase
  replyCatalog?: CatalogSnapshot | null
  configure?: (petId: PetId) => void
  modelSettings?: ModelSettings
  revoked?: (runtime: Builtin, reason: 'signedOut' | 'stale') => void
  notices?: Partial<Record<PetId, string>>
  diagnose?: (runtime: Builtin) => void
  openOfficial?: (runtime: Builtin) => Promise<void>
  onActivity?: (pet: PetId, action: ChatActivity) => void
  onPortraitOpen?: (open: boolean) => void
}

interface AudioControls {
  mic: Microphone
  speech: Speech
}

interface Props extends Controls {
  addressPrefs?: AddressPreferences
  speech?: Speech
  voice?: VoiceApi
  quiet?: boolean
  onRecording?: (id?: PetId) => void
  pets: Profile[]
  focus?: Focus
  onSelect?: (id: PetId) => void
  onClose: () => void
  api?: ChatApi
  enabled?: Partial<Record<PetId, boolean>>
  epochs?: Partial<Record<PetId, number>>
}

export function ChatPanel(props: Props) {
  return props.speech ? <Dialog {...props} speech={props.speech} /> : <Standalone {...props} />
}

function Standalone(props: Props) {
  const speech = useSpeech(!!props.focus && !props.quiet, undefined, props.pets)
  return <Dialog {...props} speech={speech} />
}

function Dialog({
  pets, focus, onClose, onSelect, api, enabled, epochs, voice, speech, onRecording, addressPrefs, ...controls
}: Props & { speech: Speech }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [selection, select] = useState<{ origin: Focus; id: PetId }>()
  const selectPet = (id: PetId) => {
    if (onSelect) onSelect(id)
    else if (focus) select({ origin: focus, id })
  }
  const selected = selection && selection.origin.serial === focus?.serial &&
    selection.origin.petId === focus.petId ? selection.id : focus?.petId
  // Never move a missing tab's draft or controls to another recipient.
  const active = pets.find(pet => pet.id === selected)
  const missing = !!selected && !active
  const lost = useRef(false)
  lost.current = missing
  const open = !!active
  const mic = useMicrophone(voice, open, speech.interrupt, onRecording, active?.id)
  const { stopChat } = speech
  const address = useAddressing(pets, mic, open, !!api, addressPrefs?.settings ?? { enabled: false, aliases: {} }, epochs, enabled)
  const review = address.review
  const labeled = pets.map(p => ({ ...p, name: petLabel(p, pets) }))
  const routes = pets.map(p => destination(p, controls.modelSettings?.snapshot.chat))

  useLayoutEffect(() => {
    if (!open) {
      if (missing) return
      select(undefined)
      return
    }
    const element = dialog.current!
    element.showModal()
    return () => {
      if (!lost.current) stopChat()
      element.close()
    }
  }, [open, stopChat, missing])

  useLayoutEffect(() => {
    if (missing && selection) onClose()
  }, [missing, selection, onClose])
  useLayoutEffect(() => {
    if (open) {
      dialog.current?.querySelector<HTMLElement>('.chat-choices [aria-pressed="true"]')
        ?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
      dialog.current?.querySelector('textarea')?.focus()
    }
  }, [open, active?.id, selected, focus?.serial])

  return (
    <dialog ref={dialog} className={'chat-panel ' + (active?.appearance ?? '')} aria-label="精灵对话"
      onCancel={event => {
        event.preventDefault()
        if (mic.view) mic.cancel()
        else if (review) address.dismiss()
        else onClose()
      }}>
      {active && focus && <div className="chat-bar">
        <div role="group" aria-label={review ? "选择点名对象" : "选择聊天对象"} className="chat-choices">
          {labeled.map((pet, index) => (
            <button key={pet.id} className={pet.appearance} aria-pressed={(review ? review.selected : active.id) === pet.id}
              onClick={() => review ? address.choose(pet.id) : selectPet(pet.id)}>
              <Fairy target="chat" instanceId={pet.id} revision={pet.generation}
                size={40} appearance={pet.appearance} packId={pet.packId} modelSettings={pet.modelSettings ?? undefined} pose="idle" />
              <span><bdi title={pet.name}>{pet.name}</bdi><small>{routes[index]!.label}</small></span>
            </button>
          ))}
        </div>
        <button className="chat-dismiss" aria-label="关闭对话" onClick={onClose}>×</button>
      </div>}
      {open && speech.name && <div role="status" className="chat-notice">
        <span><bdi>{speech.name}</bdi>{speech.phase === 'synthesizing' ? '正在合成语音' :
          speech.phase === 'queued' ? '等待朗读' : '正在朗读'}
          {speech.waiting > 0 && ' · ' + speech.waiting + ' 条排队中'}</span>
        <button onClick={() => speech.stop()}>停止朗读</button>
      </div>}
      <VoiceStatus mic={mic} />
      {active && mic.available && <AddressEntry active={active} mic={mic} address={address} />}
      {pets.map((pet, index) => {
        const route = routes[index]!
        const { target, kind } = route
        const available = !route.error && (kind === 'official' ? enabled?.[pet.runtime] === true
          : kind === 'direct' && target.direct && pet.chat?.authorized && controls.modelSettings &&
            !controls.modelSettings.preview && !controls.modelSettings.readOnly)
        const key = JSON.stringify([kind, target, kind === 'official' ? epochs?.[pet.runtime] : null])
        return <Conversation key={key} route={route} target={target} pet={labeled[index]!} {...controls}
          mic={mic} speech={speech} address={address} visible={!mic.view?.address && (review ? review.selected === pet.id : active?.id === pet.id)}
          onAddressSent={() => {
            address.dismiss()
            selectPet(pet.id)
          }}
          api={available ? api : undefined} />
      })}
    </dialog>
  )
}

// Keep each binding mounted even while its transcript is hidden. Practice
// gets an independent client, draft, and history, never an automatic fallback.
function Conversation({
  pet, target, route, visible, api, onActivity, mic, speech, address, onAddressSent, ...controls
}: Controls & AudioControls & {
  pet: Profile
  address: ReturnType<typeof useAddressing>
  onAddressSent: () => void
  target: ChatTarget
  route: Destination
  visible: boolean
  api?: ChatApi
}) {
  const [demo, setDemo] = useState(false)
  const [local] = useState(createDemo)
  const stage = useReplyStage(pet, !!api && route.kind === 'direct', visible && !mic.view,
    controls.modelSettings?.solo ? controls.replyCatalog ?? null : undefined)
  const live = useConversation(target, api, controls.revoked, stage)
  const practicing = demo && !api
  const rehearsal = useConversation(target, practicing ? local : undefined)
  useLayoutEffect(() => {
    if (api) setDemo(false)
  }, [api])
  const { cancel } = mic
  const { stopChat } = speech
  useLayoutEffect(() => () => {
    cancel(pet.id)
    stopChat(pet.id)
  }, [api, practicing, cancel, stopChat, pet.id])
  useLayoutEffect(() => {
    if (live.warning) stopChat(pet.id)
  }, [live.warning, stopChat, pet.id])

  const thread = practicing ? rehearsal : live
  const last = thread.latest
  const phase = thread.pending ? 'thinking' : !last || last.stopped || thread.boundaries.has(last.id)
    ? 'clear' : last.error ? 'failed' : 'done'
  const [edges] = useState(chatEdges)
  const reading = speech.speaking === pet.id
  useLayoutEffect(() => {
    const allowed = !!api && !practicing && visible && !mic.view && !document.hidden
    for (const kind of edges(last?.id,phase,reading,allowed)) {
      if (last) void controls.reportPhase?.(pet,kind,last.id)
    }
  },[edges,last?.id,phase,reading,visible,api,practicing,mic.view,controls.reportPhase,pet])
  const presented = useRef<string | undefined>(undefined)
  useLayoutEffect(() => {
    if (phase === 'clear' || !onActivity) return
    if (phase !== 'thinking' && last?.id === presented.current) return
    if (phase !== 'thinking') presented.current = last?.id
    onActivity(pet.id, phase)
    return () => onActivity(pet.id, 'clear')
  }, [onActivity, pet.id, phase, last?.id])

  useLayoutEffect(() => { stage.displayed(last?.id, last?.reply.length) })
  if (!visible) return null
  if (address.review) return <AddressDraft pet={pet} review={address.review} thread={live}
    label={route.label} ready={!!api} cancel={address.dismiss} sent={onAddressSent} />
  return <Thread key={practicing ? 'demo' : 'live'} pet={pet}
    stage={stage} thread={thread} route={route} demo={practicing} mic={mic} speech={speech} {...controls}
    toggle={api ? undefined : () => setDemo(!demo)} />
}

function Thread({
  pet, thread, stage, demo, route, modelSettings, configure, toggle, diagnose, openOfficial, notices, mic, speech, onPortraitOpen,
}: Controls & AudioControls & {
  pet: Profile
  stage: ReplyStage
  thread: ReturnType<typeof useConversation>
  demo: boolean
  route: Destination
  toggle?: () => void
}) {
  const [review, reviewFor] = useState<{ text: string; retry?: Turn; memory?: MemoryUse }>()
  const [share, chooseShare] = useState(false)
  const [portrait, camera] = useState<'self' | 'group'>()
  const [confirm, setConfirm] = useState(false)
  const [automatic, setAutomatic] = useState(false)
  const [launch, setLaunch] = useState<'busy' | 'failed'>()
  async function open() {
    if (launch === 'busy' || !openOfficial || !isBuiltin(pet.runtime)) return
    setLaunch('busy')
    try {
      await openOfficial(pet.runtime)
      setLaunch(undefined)
    } catch {
      setLaunch('failed')
    }
  }
  const composing = useRef(false)
  const { draft, write, turns, pending, resetting, warning, stop, send } = thread
  function reset(clear: boolean) {
    mic.cancel(pet.id)
    speech.stopChat(pet.id)
    setAutomatic(false)
    chooseShare(false)
    reviewFor(undefined)
    return thread.reset(clear)
  }
  const canRead = useMemo(() => turns.some(turn => readable(turn, false)), [turns])
  const reading = !mic.view && !resetting && canRead
    ? speech.options(pet) : undefined
  const readError = reading?.available && speech.chatError(pet.id)
  const oversize = tooLong(draft)
  const disabled = !!toggle && !demo
  const runtime = pet.runtime
  const official = route.kind === 'official' && isBuiltin(runtime) && (runtime !== 'dsh' || pet.dshEnabled)
  const canSend = !disabled && !pending && !resetting && !warning && !confirm && !review
  const direct = !demo && route.kind === 'direct' && route.target.direct
  const service = direct && !disabled && !modelSettings?.solo && !modelSettings?.preview && pet.chat?.authorized
    ? modelSettings?.snapshot.chat?.services.find(s=>s.serviceId===direct.serviceId) : undefined
  useLayoutEffect(()=>{
    chooseShare(false)
    reviewFor(undefined)
  },[service?.revision,thread.target.sessionId,thread.pending])
  const canShoot = direct && canSend && !mic.view && modelSettings && !modelSettings.preview
  const portraitOpen = !!portrait && !!canShoot
  useLayoutEffect(() => {
    if (!portraitOpen || !onPortraitOpen) return
    onPortraitOpen(true)
    return () => onPortraitOpen(false)
  }, [portraitOpen, onPortraitOpen])
  if (portraitOpen && modelSettings) {
    const { pets, chat } = modelSettings.snapshot
    const version = JSON.stringify([thread.target, chat?.revision, chat?.services.find(s => s.serviceId === direct.serviceId),
      pets.map(p => [p.id, p.enabled, p.revision, p.appearance, p.packId, p.modelSettings])])
    return <Portrait key={version} group={portrait === 'group'} pet={pet} settings={modelSettings}
      target={thread.target} route={route} draft={draft} cancel={() => camera(undefined)}
      plain={text => { camera(undefined); write(text) }}
      send={(text, photo) => { camera(undefined); thread.sendPhoto(text, photo) }} />
  }
  const allowSend = canSend && !!(direct || pet.accountRef) && !demo && !draft
  const submit = (retry?: Turn) => {
    const text = retry?.prompt ?? draft
    if (!canSend || composing.current || tooLong(text) || !text.trim()) return
    if (direct && direct.memoryRevision) reviewFor({ text, retry })
    else if (service && share && !retry) reviewFor({ text, memory:{} })
    else void send(retry)
  }

  return (
    <section className="chat-thread" aria-label={pet.name + '的对话'}>
      <div className="chat-tools">
        <span>{demo ? '离线演示' : !official ? (route.kind === 'off' ? '聊天已关闭' : route.kind === 'direct' ? '模型直连' : '官方程序未关联')
          : pet.accountRef ? '已绑定账号' : '当前 CLI 登录'}
          {official && !demo && !disabled && <small>{pet.accountRef ? ' · 最多附带最近 6 轮' : ' · 每条独立发送'}</small>}
        </span>
        {canShoot && <>
          <button onClick={() => camera('self')}>看看我</button>
          {!modelSettings?.solo && <button onClick={() => camera('group')}>和伙伴合影</button>}
        </>}
        {configure && !demo && <button disabled={!!mic.view} onClick={() => configure(pet.id)}>设置聊天模型</button>}
        <button disabled={disabled || resetting || confirm} onClick={() => void reset(false)}>
          新建会话
        </button>
        <button disabled={resetting || confirm || !thread.latest} onClick={() => { mic.cancel(pet.id); setConfirm(true) }}>
          清空本地历史
        </button>
      </div>
      {!demo && <TargetNotice route={route} settings={modelSettings} pet={pet} />}
      {stage.controls}
      {confirm ? (
        <div className="chat-notice" role="alert">
          <span>清空与{pet.name}的本地历史并停止回复？未发草稿会保留，长期记忆和服务端记录不受影响。</span>
          <button onClick={() => setConfirm(false)}>取消</button>
          <button onClick={() => { setConfirm(false); void reset(true) }}>确认清空</button>
        </div>
      ) : toggle ? (
        <div className="chat-notice">
          <span>{demo ? '使用固定回复，不发送给官方程序，不消耗额度。'
            : !official ? (route.kind === 'official' && route.error) || '可单独体验离线演示。' : notices?.[pet.runtime] ?? '当前版本仅支持陪伴或查额。通过隔离验证后才能发送。'}</span>
          <div className="chat-options">
            {official && !demo && diagnose && <button onClick={() => diagnose(runtime)}>重新检测</button>}
            {official && !demo && pet.runtime !== 'dsh' && openOfficial && <button disabled={launch === 'busy'} onClick={() => void open()}>打开原应用</button>}
            <button onClick={toggle}>{demo ? '退出演示' : '离线演示'}</button>
          </div>
        </div>
      ) : null}
      {readError && <div role="status" className="chat-notice">{readError}</div>}
      {reading?.hint && <div className="chat-notice"><span>{reading.hint}</span></div>}
      <History pet={pet} turns={turns} boundaries={thread.boundaries} active={thread.active}
        disabled={disabled} retry={canSend ? submit : undefined}
        remember={!!direct && !disabled && !!modelSettings && !modelSettings.preview}
        read={reading?.available ? turn => speech.read(pet, turn, stage.reader(turn.id)) : undefined} />
      {review?.memory && service && !confirm && review.text===draft && <SentimentReview
        target={thread.target} text={review.text} serviceRevision={service.revision} omitMemory={review.memory.omitMemory}
        cancel={()=>{reviewFor(undefined); chooseShare(false)}}
        send={token=>{
          reviewFor(undefined)
          chooseShare(false)
          if (draft===review.text) void send(undefined, undefined, review.memory, undefined, token)
        }}/>}
      {review && !review.memory && !disabled && !confirm && <Review target={thread.target} prompt={review.text}
        nextStep={!!service && share && !review.retry}
        cancel={() => reviewFor(undefined)}
        confirm={use => {
          if(service && share && !review.retry && review.text===draft){
            reviewFor({...review,memory:use})
            return
          }
          reviewFor(undefined)
          if (review.retry || review.text === draft) void send(review.retry, undefined, use)
        }} />}
      <div className="chat-composer">
        {warning && <p role="alert">{warning}</p>}
        {launch === 'failed' && <p role="alert">无法启动{appNames[pet.runtime]}，请手动打开官方程序。</p>}
        {oversize && <p role="alert">每条消息最多 8000 个字符，请分段发送。</p>}
        <div className="chat-write">
          <textarea aria-label={'写给' + pet.name} autoComplete="off" spellCheck={false}
            rows={2} placeholder={disabled ? '可以先写草稿' : '写给' + pet.name + '…'}
            value={draft} onChange={event => { reviewFor(undefined); write(event.currentTarget.value) }}
            onBlur={() => { composing.current = false }}
            onCompositionStart={() => { composing.current = true }}
            onCompositionEnd={() => { composing.current = false }}
            onKeyDown={event => {
              if (event.key !== 'Enter' || event.shiftKey || composing.current ||
                event.nativeEvent.isComposing || event.keyCode === 229) return
              event.preventDefault()
              if (!event.repeat) submit()
            }} />
          {mic.available && <VoiceButton mic={mic} locked={resetting || confirm || !!review}
            allowSend={automatic && allowSend}
            destination={() => ({ label: pet.name + ' · ' + route.label, ...thread.prepareVoice(disabled || demo ? {
              petId: pet.id, generation: pet.generation, runtime: pet.runtime, accountRef: null, sessionId: 'voice-draft',
            } : undefined) })} />}
          {pending
            ? <button className="chat-stop" onClick={() => void stop()}>停止回复</button>
            : <button disabled={!canSend || !draft.trim() || oversize} onClick={() => submit()}>
              {demo ? '模拟发送' : '发送'}
            </button>}
        </div>
        <div className="chat-hint">
          <span>{demo ? '演示与正式对话分开保存，退出应用后清除。'
            : !official ? '按所选模型服务计费。' : '发送可能消耗当前账号的订阅额度或余额。'}</span>
          {mic.available && <label title="已绑定账号、在线且没有其他草稿时生效">
            <input type="checkbox" checked={automatic && allowSend} disabled={!allowSend || !!mic.view}
              onChange={event => setAutomatic(event.currentTarget.checked)} />松手即发{direct && !!direct.memoryRevision && '（不带记忆及历史）'}
          </label>}
          {service && !pending && !review && <label>
            <input type="checkbox" checked={share} disabled={!canSend || !!mic.view}
              onChange={e=>chooseShare(e.target.checked)}/>发送前核对本轮情绪摘要
          </label>}
          <span>Shift + Enter 换行</span>
        </div>
      </div>
    </section>
  )
}
