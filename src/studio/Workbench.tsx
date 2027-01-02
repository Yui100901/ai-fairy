import { PartExportReview, usePartReview } from './interactions/PartExportReview'
import { readShelf, type Preset } from '../psychology/repository'
import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { ModelActions, type ActionPreview } from './ModelActions'
import { mappingError, setMapping } from './modelMappings'
import { DisplayOptions } from '../appearance/DisplayOptions'
import { ModelViewControls } from '../appearance/ModelViewControls'
import { useModelRetry } from '../appearance/useModelRetry'
import { TossPreview } from '../play/TossPreview'
import { Fairy } from '../appearance/Fairy'
import type { PartChange } from './PartWorkbench'
import { ExportProgram } from '../solo/ExportDialog'
import { defaultShortcuts } from '../pet/Play'
import { Shortcuts } from '../pet/Shortcuts'
import type { Builtin, PetId } from '../preview/model'
import { shortId, type CreatePet, type Patch, type Profile, type Snapshot } from '../profiles/model'
import type { Speech } from '../voice/speech'
import { voiceRange } from '../voice/expression'
import { Destination } from '../voice/settings/Audition'
import { resolveSpeech, type TtsApi, type TtsConfig } from '../voice/tts'
import { BookSelect, LibraryEditor, failure, useLibrary, type Confirm, type Shelf } from './LibraryEditor'
import type { Run } from './LineAudio'
import { actions, defaultDialogue, lookKey, newId, lineLabel, voiceModes, type Dialogue, type Grant,
  type Studio, type StudioApi, type StudioEdit, type Work } from './model'
import { actionPose, sceneAction } from './scenes'
import { ApplyPersona, PublicEditor, moduleError } from './Modules'
import { PartWorkEditor, usePartWorkApply } from './interactions/PartWork'
import './studio.css'

const MindWorkbench = lazy(async () => ({ default: (await import('../psychology/Author')).Author }))
const ActionWorkbench = lazy(async () => ({ default: (await import('./actions/ActionWorkbench')).ActionWorkbench }))
const PartWorkbench = lazy(async () => ({ default: (await import('./PartWorkbench')).PartWorkbench }))
const partPage = 6

interface Props {
  create?: (value: CreatePet) => Promise<Profile>
  studio: Studio
  pets: Profile[]
  chat?: Snapshot['chat']
  initialPartPet?: PetId
  saveProfile?: (pet: Profile, patch: Patch) => Promise<void>
  api?: StudioApi
  tts: TtsConfig
  ttsApi?: TtsApi
  speech: Speech
  edit: (change: StudioEdit) => Promise<Snapshot>
  summon: (id: PetId) => Promise<void>
  close: () => void
}

const builtins: Record<Builtin, string> = { codex: '白龙', antigravity: '星猫', dsh: '蓝鲸' }
const pages = ['形象搭配', '台词与语音', '应用与导出', '人设与行为', '动作库', '心理与行为', '部位互动']

function blank(id: string = newId()): Work {
  return { id, name: '', appearance: 'codex', packId: null, scale: 1,
    shortcuts: [...defaultShortcuts], dialogue: defaultDialogue() }
}

function useModal() {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])
  return ref
}

interface Question { question: string; yes: string; proceed: () => void }
function Ask({ question, yes, proceed, cancel }: Question & { cancel: () => void }) {
  const ref = useModal()
  return <dialog className="fs-question" ref={ref} aria-labelledby="fs-question"
    onCancel={event => { event.preventDefault(); event.stopPropagation(); cancel() }}>
    <p id="fs-question">{question}</p>
    <div className="fs-row">
      <button onClick={cancel}>取消</button>
      <button className="fs-primary" onClick={() => { cancel(); proceed() }}>{yes}</button>
    </div>
  </dialog>
}

type Choices = { grant?: Grant; dialogue?: boolean; details?: boolean; behavior?: boolean; parts?: boolean }
function Deploy({ studioRevision, work, pet, shelf, api, tts, disabled, apply, run, create, saved, dirty }: {
  studioRevision: number
  saved?: Work
  dirty: boolean
  create?: () => void
  work: Work
  pet?: Profile
  shelf: Shelf
  api?: StudioApi
  tts: TtsConfig
  disabled: boolean
  apply: (summon: boolean, choices: Choices) => void
  run: Run
}) {
  const [companions,setCompanions]=useState<Preset[]>([])
  const [companion,setCompanion]=useState<Preset>()
  const [share,include]=useState(false)
  const [loadError,warn]=useState('')
  useEffect(()=>{
    setCompanion(undefined);include(false);warn('')
  },[work.id,work.packId])
  useEffect(()=>{
    if(!share)return
    let active=true
    void readShelf().then(s=>{if(active){setCompanions(s.presets);warn(s.problem??'')}},()=>{if(active)warn('无法读取配方库')})
    return ()=>{active=false}
  },[share])
  const [allow, setAllow] = useState(false)
  const [expressive, setExpressive] = useState(false)
  const [dialogue, setDialogue] = useState(false)
  const [details, setDetails] = useState(false)
  const [behavior, setBehavior] = useState(false)
  const { option, parts } = usePartWorkApply(work, pet)
  const { library } = shelf
  const { service, error, params, capabilities } = resolveSpeech(tts, pet)
  const strategy = work.dialogue.voice
  const usesTts = strategy === 'line'
    ? library?.lines.some(line => line.voice !== 'audio' && line.voice !== 'silent')
    : strategy !== 'audio' && strategy !== 'silent'
  const network = !!pet && !!library && service && !error && service.kind !== 'system' &&
    usesTts
  const grant = network && dialogue && allow ? { libraryId: library.id, serviceId: service.serviceId,
    revision: service.revision, ...(expressive && { expressive }) } : undefined
  const choices: Choices = { ...(dialogue && { dialogue, grant }), ...(details && { details }),
    ...(behavior && { behavior }), ...(parts && { parts }) }
  const pack = work.packId
  const selected = shelf.packs.find(p => p.packId === pack)
  const local = pack && selected && !selected.model && pet?.packId === pack ? pet.partDesigns?.[pack] : undefined
  const design = local && local.packId === pack ? local : undefined
  const review = usePartReview(api, design && pet ? {
    studioRevision, workId: work.id, petId: pet.id, revision: pet.revision,
  } : undefined, library?.id)
  const merge = review.enabled && design
  const rules = design?.interactions.rules ?? []
  const phrases = rules.flatMap(rule => rule.line ? [rule.line] : [])
  const files = ['manifest.json', 'appearance.json', '动作素材', ...(library ? ['lines.json', ...(library.lines.some(l => l.audio) ? ['台词原音'] : [])] : []),
    ...(merge ? ['本只部位互动'] : []),
    ...(work.persona ? ['persona.json'] : []), ...(work.behavior ? ['behavior.json'] : []), ...(share&&companion?['psychology.json']:[])]
  return <>
    {create && <div className="fs-module">
      <strong>新建 · {work.name.trim() || '未命名作品'}</strong>
      <p>使用作品的形象、大小、快捷动作、台词和行为。新身份默认关闭聊天，使用空白私人空间。人设需另行确认。</p>
      {work.partDesign && <p>新精灵会带入作品中已保存的部位设计。</p>}
      <button disabled={disabled} onClick={create}>从作品新建独立精灵</button>
    </div>}
    <strong>应用到{pet ? ' ' + pet.name + ' · ' + shortId(pet.id) : '已有精灵'}</strong>
    {pet ? <>
      <p>默认仅换装为 {selected?.displayName ?? builtins[work.appearance]}。保留桌面大小、模型、账号、私人人设、记忆及 TTS 偏好。跟随形象的台词与行为会随换装改变。</p>
      <label className="fs-check"><input type="checkbox" checked={details} onChange={e => setDetails(e.target.checked)} />
        同时更改昵称和快捷动作 · {work.name} · {work.shortcuts.length} 项</label>
      <label className="fs-check"><input type="checkbox" checked={dialogue} onChange={e => {
        setDialogue(e.target.checked)
        setAllow(false)
        setExpressive(false)
      }} />同时应用台词与语音 · {library?.name ?? '无自定义台词'} · {strategy === 'line' ? '按每句设置' : voiceModes[strategy]}</label>
      <label className="fs-check"><input type="checkbox" checked={behavior} onChange={e => setBehavior(e.target.checked)} />
        同时应用行为 · {work.behavior ? '以作品预设替换本机覆盖' : '清除本机覆盖，恢复继承'}</label>
      {option}
    </> : <p>从左侧选择要更新的精灵。临时分身随原件同步。</p>}
    {pet?.grant && <p>当前已授权自动联网。替换台词时将重置，库或服务变更后失效。可在精灵卡片的「设置 → 对话设置」撤销授权。</p>}
    {pet && usesTts && error && <p className="fs-warning">{error}</p>}
    {dialogue && network && <div className="fs-confirm">
      <Destination service={service} />
      <details><summary>核对服务版本 {service.revision} · 台词与参数</summary>
        <p>跟随原件 · 语速 {params.speed} · 音高 {params.pitch} · 音量 {params.volume} · 情感 {params.emotion || '中性'}
          {params.instructions && ' · '+params.instructions}</p>
        <ul>{library.lines.filter(line => strategy !== 'line' || !['silent','audio'].includes(line.voice))
          .map(line => <li key={line.id}>{line.text}</li>)}</ul>
      </details>
      <p>允许后，互动和空闲时可自动发送“{library.name}”中的台词及合成参数给“{service.name}”，可能产生费用。
        变更库或服务后需重新授权。未勾选时可显示文字或使用原音。</p>
      <label className="fs-check"><input type="checkbox" checked={allow}
        onChange={event => {setAllow(event.target.checked); setExpressive(false)}} />允许此精灵自动联网朗读该库</label>
      {allow && (capabilities.speed || capabilities.pitch || capabilities.emotion || capabilities.instructions) &&
        <label className="fs-check"><input type="checkbox" checked={expressive}
          onChange={event => setExpressive(event.target.checked)} />同时允许心理表现调整服务支持的参数（{voiceRange}）。
          未勾选或超出范围时，参数有变化的台词跳过联网。</label>}
    </div>}
    <div className="fs-row">
      <button disabled={!pet || disabled} onClick={() => apply(false, choices)}>仅应用</button>
      <button className="fs-primary" disabled={!pet || disabled}
        onClick={() => apply(true, choices)}>应用并召唤</button>
    </div>
    <div className="fs-separator" />
    {pet && work.persona && !disabled && <ApplyPersona run={run} pet={pet} persona={work.persona} />}
    <ExportProgram api={api?.solo} item={saved} kind="work" dirty={dirty} />
    <strong>导出素材</strong>
    {api&&pack&&!selected?.model&&<div className="fs-module">
      {design && <>
        <label className="fs-check"><input type="checkbox" checked={review.enabled}
          onChange={event => review.toggle(event.target.checked)} />合并当前精灵的部位互动</label>
        <p>默认沿用形象包的作者设置。勾选后以本只已保存的同部位、同手势规则覆盖作者设置。</p>
        <p>核对将公开的部位设置 · 本只 {rules.length} 条规则 · {phrases.length} 句自定义短句</p>
        {merge && pet && <PartExportReview state={review} owner={pet.name + ' · ' + shortId(pet.id)} />}
      </>}
      <label><input type="checkbox" checked={share} onChange={e=>{include(e.target.checked);setCompanion(undefined)}}/>随形象包附带公开心理配方</label>
      {share&&<>
        <select aria-label="随包心理配方" value={companion?.module.id??''} onChange={e=>setCompanion(companions.find(p=>p.module.id===e.target.value))}>
          <option value="">选择已另存的配方</option>
          {companions.map(p=><option key={p.module.id} value={p.module.id}>{p.name} · v{p.module.revision}</option>)}
        </select>
        <p>{loadError||'独立程序不采用心理附件。配方仅包含公开设置，不带本只调整、经历、授权或历史版本。'}</p>
        {companion?.module.dependencies?.map(d=><p key={d.sourceId}>{d.sourceId} v{d.major} · {d.actions.join('、')}</p>)}
      </>}
    </div>}
    {pack && !selected?.model && <p>分享清单 · {files.join('、')}</p>}
    <p>{selected?.model ? '含三维模型的形象包不自动分享，可单独导出台词库。'
      : pack ? '形象包包含形象、动作、当前选定的台词库及其原音。' : '内置形象由程序绘制，仅支持单独导出台词库。'}
      作品设置、TTS 配置、密钥、授权和账号不会导出。</p>
    <div className="fs-row">
      {api && library && <button disabled={!!shelf.draft} onClick={() => run(async () => {
        if (await api.exportBook(library.id)) return '已导出台词库和原音。'
      })}>导出台词库</button>}
      {api && pack && !selected?.model && <button disabled={disabled || (share && !companion) || (review.enabled && !review.approval)} onClick={() => run(async () => {
        if(share&&companion) {
          const current=(await readShelf()).presets.find(p=>p.module.id===companion.module.id)
          if(JSON.stringify(current?.module)!==JSON.stringify(companion.module))throw Error('配方已变化，请重新选择。')
        }
        const modules = { persona: work.persona, behavior: work.behavior, ...(share && companion ? { psychology: companion.module } : {}) }
        if (review.enabled && !review.approval) return
        try {
          if (await api.exportPack(pack, library?.id ?? 'none', modules, ...(review.approval ? [review.approval] : []))) return '已导出形象包。'
        } finally {
          review.confirm(false)
        }
      })}>导出作品形象包</button>}
    </div>
  </>
}

export function FairyStudio({ create, studio, pets, api, speech, tts, ttsApi, edit, summon, close,
  chat, initialPartPet, saveProfile }: Props) {
  const dialog = useModal()
  const body = useRef<HTMLDivElement>(null)
  const [initial, setInitial] = useState<Work | undefined>(studio.works[0])
  const [work, setWork] = useState(() => initial ?? blank())
  const [target, setTarget] = useState<string>(initialPartPet ?? '')
  const [page, setPage] = useState(initialPartPet ? partPage : 0)
  const [partDirty, setPartDirty] = useState(false)
  const [affinityDirty, setAffinityDirty] = useState(false)
  const [affinityBusy, setAffinityBusy] = useState(false)
  const partsChanged = partDirty || affinityDirty
  const [openedMind, openMind] = useState(false)
  const [mindDirty, setMindDirty] = useState(false)
  const [mindBusy, setMindBusy] = useState(false)
  const [openedActions, openActions] = useState(false)
  const [actionDirty, setActionDirty] = useState(false)
  const [actionBusy, setActionBusy] = useState(false)
  const model = useModelRetry()
  const [framing, setFraming] = useState(false)
  const [audition, setAudition] = useState<ActionPreview>()
  const [busy, setBusy] = useState(false)
  const [generating, setGenerating] = useState(false)
  const [status, setStatus] = useState<{ text: string; error?: boolean }>()
  const [ask, setAsk] = useState<Question>()
  const lock = useRef(false)
  const confirm: Confirm = (question, yes, proceed) => setAsk({ question, yes, proceed })
  const run: Run = async request => {
    if (lock.current) return
    lock.current = true
    setBusy(true)
    setStatus(undefined)
    try {
      const text = await request()
      if (text) setStatus({ text })
    } catch (reason) {
      setStatus({ text: failure(reason), error: true })
    } finally {
      lock.current = false
      setBusy(false)
    }
  }

  function patch(value: Partial<Work>) {
    setWork(current => ({ ...current, ...value }))
    setStatus(undefined)
  }
  const update = (dialogue: Partial<Dialogue>) => patch({ dialogue: { ...work.dialogue, ...dialogue } })
  const shelf = useLibrary(api, work, studio, libraryId => update({ libraryId }), run, confirm)
  const { line, draft, library, packs } = shelf
  const pet = pets.find(item => item.enabled && item.id === target)
  const selectedPet = pet ?? (target ? undefined : pets.find(item => item.enabled && item.packId) ?? pets.find(item => item.enabled))
  const look = lookKey(work)
  const sourcePack = packs.find(pack => pack.packId === work.packId)
  const play = page === 0 && sourcePack?.model ? audition : undefined
  const framePreview = page === 0 && framing && !!sourcePack?.model
  const mappingProblem = shelf.loading ? undefined : mappingError(look, sourcePack?.model, work.modelSettings)
  const lookName = work.packId ? sourcePack?.displayName ?? '本地形象' : builtins[work.appearance]
  const atom = !play && line?.action ? shelf.atoms?.get(line.action) : undefined
  const action = play?.action ?? atom?.actionId ?? (line ?
    (line.action && Object.hasOwn(actions, line.action) ? line.action : sceneAction[line.scene]) : 'idle')
  const actionName = atom?.name ?? actions[action]
  const saved = studio.works.find(item => item.id === work.id)
  const changed = JSON.stringify(initial ?? blank(work.id)) !== JSON.stringify(work)
  const conflict = JSON.stringify(initial) !== JSON.stringify(saved)
  const dirty = changed || !!draft
  const seconds = work.dialogue.idleSeconds
  const invalid = !work.name.trim() || [...work.name.trim()].length > 12 ? '请填写 1–12 个字符的作品名称。' :
    !Number.isInteger(seconds) || (seconds !== 0 && (seconds < 10 || seconds > 3600)) ?
      '空闲间隔可填 0 或 10–3600 的整数。' : moduleError(work, shelf.book)
  const blocked = !api || !!mappingProblem || !!invalid || !!shelf.error || shelf.loading || !!draft || generating
  const canDeploy = !blocked && !!saved && !dirty && !conflict
  const defaultId = studio.defaults[look]

  useLayoutEffect(() => {
    setAudition(undefined)
    if (body.current) body.current.scrollTop = 0
  }, [page, work.id])
  useEffect(() => { if (draft) setStatus(undefined) }, [draft])

  function guard(proceed: () => void) {
    if (busy) return
    if (dirty || generating) confirm('放弃未保存的作品和台词修改？临时语音也会清理。', '放弃修改', proceed)
    else proceed()
  }

  function leave(proceed: () => void) {
    if (busy || actionBusy || mindBusy || affinityBusy) return
    if (partsChanged) confirm('放弃未保存的部位互动、好感度设置和工作台中的其他草稿？', '放弃修改', proceed)
    else if (mindDirty) confirm('放弃未保存的心理配方和工作台中的其他草稿？', '放弃修改', proceed)
    else if (actionDirty) confirm(dirty || generating ? '放弃未保存的动作、作品和台词修改并清理临时语音？' :
      '放弃未保存的动作修改并离开工作台？', '放弃修改', proceed)
    else guard(proceed)
  }

  function changeParts(proceed: () => void) {
    const change = () => {
      setPartDirty(false)
      setAffinityDirty(false)
      setStatus(undefined)
      proceed()
    }
    if (partsChanged) confirm('放弃本只未保存的部位互动和好感度设置？', '放弃修改', change)
    else change()
  }

  function changePage(index: number) {
    if (index === page) return
    const select = () => {
      if (index === 4) openActions(true)
      if (index === 5) openMind(true)
      setPage(index)
      setStatus(undefined)
    }
    if (page === partPage) changeParts(select)
    else select()
  }

  async function savePartWork(change: StudioEdit) {
    if (lock.current) throw Error('正在保存，请稍后重试。')
    lock.current = true
    setBusy(true)
    try {
      return await edit(change)
    } finally {
      lock.current = false
      setBusy(false)
    }
  }

  async function saveParts(change: PartChange) {
    if (!selectedPet || !saveProfile || ('partDesign' in change &&
      (!selectedPet.packId || (change.partDesign && selectedPet.packId !== change.partDesign.packId)))) {
      throw Error('当前精灵或形象已变化，请重新选择。')
    }
    if (lock.current) throw Error('正在保存，请稍后重试。')
    lock.current = true
    setBusy(true)
    setStatus(undefined)
    try {
      await saveProfile(selectedPet, change)
      if ('partDesign' in change) {
        setPartDirty(false)
        setStatus({ text: change.partDesign ? '已保存本只精灵的部位互动。' : '已恢复形象自带的部位互动。' })
      }
    } finally {
      lock.current = false
      setBusy(false)
    }
  }

  function open(next?: Work) {
    setFraming(false)
    setAudition(undefined)
    shelf.reset()
    setInitial(next)
    setWork(next ?? blank())
    setPage(0)
    setStatus(undefined)
  }

  function save(copy = false) {
    run(async () => {
      const value = { ...work, id: copy ? newId() : work.id, name: work.name.trim() }
      const result = await edit({ type: 'save', work: value })
      const stored = result.studio?.works.find(item => item.id === value.id) ?? value
      setInitial(stored)
      setWork(stored)
      return '作品已保存。可新建独立精灵或应用到已有精灵。'
    })
  }

  function apply(show: boolean, choices: Choices) {
    if (!pet || !canDeploy) return
    run(async () => {
      await edit({ type: 'apply', id: work.id, petId: pet.id, revision: pet.revision, ...choices })
      if (show) {
        flushSync(close)
        await summon(pet.id)
      } else return '已应用到 ' + pet.name + ' · ' + shortId(pet.id) + '。'
    })
  }

  function changeDefault(libraryId?: string) {
    confirm('立即更新“' + lookName + '”的默认台词？所有跟随该形象的精灵都会受影响。',
      libraryId ? '确认设为默认' : '确认恢复原配', () => run(async () => {
        await edit({ type: 'default', key: look, libraryId })
        return '已更新形象的默认台词。'
      }))
  }

  const choose = <BookSelect shelf={shelf} work={work} studio={studio} />
  return <dialog ref={dialog} className="fairy-studio" aria-labelledby="fs-title"
    onCancel={event => {
      if (event.target !== event.currentTarget) return
      event.preventDefault()
      leave(close)
    }}>
    <fieldset className="fs-shell" disabled={busy || actionBusy || mindBusy || affinityBusy}>
      <div className="fs-top fs-row">
        <h2 id="fs-title">精灵工作台</h2>
        {page >= 4 ? <span className="fs-grow">{pages[page]}</span> : <>
        <select className="fs-grow" aria-label="我的作品" value={saved?.id ?? ''}
          onChange={event => {
            const next = studio.works.find(item => item.id === event.target.value)
            if (next) guard(() => open(next))
          }}>
          {!saved && <option value="">新作品</option>}
          {studio.works.map(item => <option value={item.id} key={item.id}>{item.name} · {item.id.slice(-6)}</option>)}
        </select>
        <button onClick={() => guard(() => open())}>新建作品</button>
        {saved && <button className="fs-danger" disabled={conflict} onClick={() => confirm('删除“' + saved.name +
          '”及未保存的修改？台词库和已应用的精灵保留。', '确认删除', () => run(async () => {
            const result = await edit({ type: 'delete', id: saved.id })
            open(result.studio?.works[0])
            return '已删除作品。'
          }))}>删除作品</button>}
        </>}
        <button className="fs-close" aria-label="关闭工作台" onClick={() => leave(close)}>×</button>
      </div>
      <div className="fs-tabs" role="group" aria-label="工作台页面">
        {pages.map((label, index) => <button key={index} aria-pressed={page === index}
          onClick={() => changePage(index)}>
          {label}{((index === 4 && actionDirty) || (index === 5 && mindDirty) || (index === partPage && partsChanged)) &&
            <span aria-hidden="true" title="有未保存修改"> •</span>}
        </button>)}
      </div>
      <div className={page >= 4 ? 'fs-middle fs-actions' : 'fs-middle'}>
        {page < 4 && <div className="fs-side">
          <div className={'fs-scene ' + work.appearance}>
            <div className="sky"><i /><i /><i /><i /></div>
            <div className="fs-bubble">{line?.text.trim() || '很高兴见到你！'}</div>
            <div className="fs-visual" role="img" aria-label={lookName + ' · ' + actionName}>
              <Fairy {...model.display} target={'work/' + work.id} appearance={work.appearance} pose={actionPose(action)} packId={work.packId}
                modelSettings={sourcePack && (framePreview || play)
                  ? { ...(work.modelSettings?.packId === sourcePack.packId ? work.modelSettings : {}),
                    packId: sourcePack.packId, mode: '3d', previewClip: play?.previewClip }
                  : work.modelSettings}
                action={action} sourceId={atom?.sourceId} size={126} />
            </div>
            <strong>{work.name.trim() || '未命名作品'}</strong>
            <span>{lookName} · {line && lineLabel(line) + ' / '}{actionName}</span>
          </div>
          <label>目标精灵<select aria-label="目标精灵" value={pet?.id ?? ''}
            onChange={event => { setTarget(event.target.value); setStatus(undefined) }}>
            <option value="">选择已有精灵</option>
            {pets.filter(item => item.enabled).map(item => <option value={item.id} key={item.id}>{item.name} · {shortId(item.id)}</option>)}
          </select></label>
          <p>{pet ? '沿用此精灵的声音和账号。' : '试听 TTS 或应用前请选择精灵。'}</p>
        </div>}
        <div className="fs-main">
          {page === partPage && <Suspense fallback={<p className="fs-loading" role="status">正在打开部位互动…</p>}>
            <PartWorkbench studio={studio} pets={pets} pet={selectedPet} api={api} chat={chat} shelf={shelf} edit={savePartWork}
              onSelect={value => changeParts(() => setTarget(value))}
              onSave={saveProfile && saveParts} onDirty={setPartDirty} busy={busy} status={partDirty ? undefined : status?.text}
              onAffinityDirty={setAffinityDirty} onAffinityBusy={setAffinityBusy} />
          </Suspense>}
          {openedMind && <Suspense fallback={page === 5 ? <p className="fs-loading" role="status">正在打开心理配方…</p> : null}>
            <MindWorkbench visible={page === 5} tts={tts} packs={packs} pets={pets} onBusy={setMindBusy} onDirty={setMindDirty} confirm={confirm}/>
          </Suspense>}
          {openedActions && <Suspense fallback={page === 4 ? <p className="fs-loading" role="status">正在打开动作库…</p> : null}>
            <ActionWorkbench visible={page === 4} api={api?.author} packs={packs} pets={pets}
              onBusy={setActionBusy} onDirty={setActionDirty} confirm={confirm} />
          </Suspense>}
          {page < 4 && <div className="fs-body" ref={body}>
            {model.prompt}
            {!api && <p className="fs-warning">当前为浏览器预览。保存、导入、导出及联网合成请使用桌面版。</p>}
            {shelf.error && <div className="fs-row">
              <p role="alert">{shelf.error} 无可用台词时保留原有互动。</p>
              <button onClick={shelf.reload}>重新读取</button>
            </div>}
            {conflict && <p role="alert">{saved ? '作品已由其他窗口更改。' : '原作品已删除。'}请另存为新作品，或
              <button onClick={() => guard(() => open(saved))}>重新载入</button></p>}
            {page === 0 ? <>
              <div className="fs-fields">
                <label>作品名称<input value={work.name} placeholder="也是新建时的昵称"
                  onChange={event => patch({ name: event.target.value })} /></label>
                <label>形象<select aria-label="形象" value={look} disabled={!!draft}
                  onChange={event => {
                    const id = event.target.value
                    const source = packs.find(pack => pack.packId === id)
                    const select = () => {
                      setFraming(false)
                      setAudition(undefined)
                      patch({ ...(source ? { packId: id } : { appearance: id as Builtin, packId: null }),
                        modelSettings: undefined, partDesign: undefined, persona: source?.persona, behavior: source?.behavior })
                      if (work.modelSettings) setStatus({ text: '形象已更换，按新形象重新选择显示方式、取景和动作。' })
                    }
                    if (work.partDesign) confirm('切换形象会移除作品草稿中的部位设计和动画映射，并重新载入公开人设和行为。已应用的精灵不受影响。', '切换形象', select)
                    else if (work.modelSettings?.clips) confirm('切换形象会清除当前作品的动画映射，重新载入新形象的公开人设和行为。已应用的精灵不受影响。', '切换形象', select)
                    else if (work.persona || work.behavior) confirm('切换形象会重新载入对应公开人设和行为，替换当前作品草稿中的两项设置。', '切换形象', select)
                    else select()
                  }}>
                  <optgroup label="内置形象">{Object.entries(builtins).map(([key, name]) =>
                    <option key={key} value={key}>{name}</option>)}</optgroup>
                  {work.packId && !packs.some(pack => pack.packId === work.packId) &&
                    <option value={work.packId}>原形象不可用</option>}
                  {!!packs.length && <optgroup label="已安装形象">{packs.map(pack =>
                    <option key={pack.packId} value={pack.packId}>{pack.displayName} · {pack.packId.slice(-6)}</option>)}</optgroup>}
                </select></label>
              </div>
              <p>简单 2D 图片通常更省资源，3D 模型可能增加 GPU 和电量消耗。</p>
              {sourcePack?.model && <>
                <DisplayOptions pack={sourcePack} settings={work.modelSettings} change={modelSettings => {
                  if (modelSettings?.mode !== work.modelSettings?.mode) {
                    setFraming(false)
                    setAudition(undefined)
                  }
                  patch({ modelSettings })
                }} />
                <button type="button" aria-expanded={framePreview}
                  onClick={() => { setAudition(undefined); setFraming(!framing) }}>
                  {framePreview ? '结束取景预览' : '调整三维取景'}
                </button>
                {framePreview && <>
                  <ModelViewControls model={sourcePack.model} packId={sourcePack.packId} settings={work.modelSettings}
                    onChange={modelSettings => patch({ modelSettings })} />
                  <p>此处临时显示三维模型。保存作品后应用到目标精灵才会改变桌面构图。</p>
                </>}
                <button type="button" aria-expanded={!!play} onClick={() => {
                  setFraming(false)
                  setAudition(play ? undefined : { action: 'idle' })
                }}>{play ? '结束动画预览' : '编辑模型动作'}</button>
                {play && <ModelActions key={work.id + '/' + sourcePack.packId}
                  model={sourcePack.model} packId={sourcePack.packId} settings={work.modelSettings}
                  change={modelSettings => patch({ modelSettings })} preview={play} play={setAudition} />}
              </>}
              <details>
                <summary>重力与抛掷预设</summary>
                <TossPreview key={work.id} pet={work} />
              </details>
              {mappingProblem && !play && <div className="fs-warning" role="alert">{mappingProblem}
                <button type="button" onClick={() => patch({ modelSettings: setMapping(look, work.modelSettings) })}>
                  恢复全部默认映射
                </button>
              </div>}
              {choose}
              <div className="fs-row">
                <button onClick={() => setPage(1)}>{shelf.book ? '编辑台词与语音' : '创建或导入台词'}</button>
                {library && library.id !== defaultId && <button disabled={!!draft}
                  onClick={() => changeDefault(library.id)}>设为形象默认库</button>}
                {defaultId && <button disabled={!!draft} onClick={() => changeDefault()}>恢复形象原配</button>}
              </div>
              <p>跟随形象时优先使用本机默认库，再使用原配库。没有台词时保留原有互动提示。</p>
              <div className="fs-fields">
                <label>作品语音<select aria-label="作品语音" value={work.dialogue.voice}
                  onChange={event => update({ voice: event.target.value as Dialogue['voice'] })}>
                  <option value="line">按每句设置</option>
                  {Object.entries(voiceModes).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
                </select></label>
                <label>空闲间隔（秒，0 关闭）<input aria-label="空闲间隔" type="number" min={0} max={3600}
                  value={Number.isFinite(seconds) ? seconds : ''}
                  onChange={event => update({ idleSeconds: event.target.valueAsNumber })} /></label>
              </div>
              <PartWorkEditor work={work} pet={pet} patch={patch} />
              <Shortcuts value={work.shortcuts} onChange={shortcuts => patch({ shortcuts })} />
            </> : page === 1 ? <>
              {work.dialogue.voice !== 'line' && <div className="fs-row">
                <p className="fs-warning">作品统一使用“{voiceModes[work.dialogue.voice]}”，会覆盖本句语音设置。</p>
                <button onClick={() => update({ voice: 'line' })}>恢复按每句设置</button>
              </div>}
              {!draft && choose}
              <LibraryEditor shelf={shelf} confirm={confirm} api={api} pet={pet} speech={speech}
                tts={tts} ttsApi={ttsApi} run={run} generating={setGenerating} />
            </> : page === 3 ? <PublicEditor work={work} patch={patch} book={shelf.book} /> :
              <Deploy studioRevision={studio.revision} create={create && (() => run(async () => {
                const created = await create({ name: work.name, appearance: work.appearance, packId: work.packId,
                  workId: work.id, studioRevision: studio.revision })
                setTarget(created.id)
                return '已新建 ' + created.name + ' · ' + shortId(created.id) + '。'
              }))} key={JSON.stringify([studio.revision, work.id, work.packId, work.dialogue.libraryId, pet?.id, pet?.revision, pet?.dialogue?.libraryId, library?.id, tts.revision])}
              work={work} shelf={shelf} pet={pet} api={api} tts={tts} disabled={!canDeploy}
              saved={saved} dirty={dirty || conflict || actionDirty || mindDirty}
              apply={(show, choices) => show && (actionDirty || mindDirty) ? leave(() => apply(true, choices)) : apply(show, choices)} run={run} />}
          </div>}
        </div>
      </div>
      {page < 4 && <div className="fs-bottom fs-row">
        <div className="fs-message" role={status?.error ? 'alert' : 'status'}>
          {busy ? '处理中…' : generating ? '正在生成语音，修改台词或切换精灵将停止。' : status?.text ||
            (draft ? shelf.invalid || '台词库尚未保存。' : shelf.loading ? '正在读取素材…' :
              (mappingProblem && '请在形象搭配页修复动画映射。') || invalid ||
              (dirty || !saved ? '保存作品不会更改目标精灵。' : '已保存到本机'))}
        </div>
        {draft ? <>
          <button onClick={() => confirm('放弃台词修改和临时语音？', '放弃修改', shelf.reset)}>放弃草稿</button>
          <button className="fs-primary" disabled={!api || !!shelf.invalid || generating}
            onClick={shelf.save}>另存台词库</button>
        </> : <>
          {initial && <button disabled={blocked} onClick={() => save(true)}>另存为新作品</button>}
          {canDeploy ? page !== 2 && <button className="fs-primary" onClick={() => setPage(2)}>前往应用</button> :
            <button className="fs-primary" disabled={blocked || !!conflict || canDeploy}
              onClick={() => save()}>保存作品</button>}
        </>}
      </div>}
    </fieldset>
    {ask && <Ask {...ask} cancel={() => setAsk(undefined)} />}
  </dialog>
}
