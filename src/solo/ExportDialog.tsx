import { useEffect, useRef, useState } from 'react'
import { Fairy } from '../appearance/Fairy'
import { drawFairy } from '../appearance/drawFairy'
import type { Work } from '../studio/model'
import { ActionPicker } from './ActionPicker'
import { PublishedLines } from './PublishedLines'
import { ModelConsent, modelReady, type ModelTerms } from './ModelConsent'
import type { IconChoice, Phase, Preview, Saved, Selection, SoloApi, Template } from './export'
import { destination, signatureLabel } from './platform'
import './export.css'

type Source = Pick<Work, 'id' | 'name' | 'appearance' | 'packId'> & { shortcuts?: string[]; modelSettings?: Work['modelSettings'] | null }
type Entry = { api?: SoloApi; item?: Source; kind: 'work' | 'pet'; dirty?: boolean; disabled?: boolean }
type Setup = { template?: Template; terms?: ModelTerms | null; error?: string }
const stages = { preparing: '正在准备', writing: '正在写入', checking: '正在复核' }
const options = { lines: '台词', audio: '原音', persona: '公开人设', behavior: '行为规则' } as const
const bytes = (n: number) => n >= 1024 ** 2 ? (n / 1024 ** 2).toFixed(2) + ' MiB' : Math.ceil(n / 1024) + ' KiB'
const reason = (error: unknown) => error instanceof Error ? error.message : String(error)
function fields(input: Selection, template?: Template) {
  const target = destination(template)
  if (template && !target) return '该模板的系统或处理器架构暂不支持导出。'
  const { program, nickname, edition } = input
  if (!program.trim() || !nickname.trim() || !edition.trim()) return '请填写程序名、昵称与版本。'
  if (program.trim() !== program || program.startsWith('.') || program.endsWith('.') || /[\\/:*?"<>|\u202d\u202e]/.test(program) ||
      target && program.toLowerCase().endsWith(target.suffix.toLowerCase())) {
    return '请输入有效程序名，去掉路径、特殊符号和文件后缀。'
  }
  if (nickname.trim() !== nickname || nickname.includes('://') || /[\\<>]/.test(nickname)) {
    return '昵称不能包含链接、尖括号或首尾空格。'
  }
  if (edition.split('.').length !== 3 || edition.split('.').some(n => !/^\d{1,5}$/.test(n) || Number(n) > 65535)) {
    return '版本请填写三段数字，如 1.0.0。每段为 0 至 65535。'
  }
  return ''
}
function portrait(item: Source): IconChoice {
  if (item.packId) return { kind: 'portrait' }
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 256
  const context = canvas.getContext('2d')
  if (!context) throw new Error('无法绘制头像，请选择本地图标。')
  drawFairy(context, { appearance: item.appearance, size: 256, pose: 'idle' })
  return { kind: 'portrait', builtin: canvas.toDataURL('image/png').split(',')[1] }
}

// Installer preview icons are small inline thumbnails in the export DTO.
async function decodeIcon(png: string) {
  const bytes = Uint8Array.from(atob(png), char => char.charCodeAt(0))
  return createImageBitmap(new Blob([bytes], { type: 'image/png' }))
}

function FinalIcon({ png }: { png: string }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    let stale = false
    if (!window.createImageBitmap) return
    void decodeIcon(png).then(image => {
      if (!stale) ref.current?.getContext('2d')?.drawImage(image, 0, 0, 88, 88)
      image.close()
    }).catch(() => {})
    return () => { stale = true }
  }, [png])
  return <canvas ref={ref} width={88} height={88} style={{ width: 44, height: 44 }} role="img" aria-label="最终图标" />
}

export function ExportProgram({ api, item, kind, dirty, disabled }: Entry) {
  const [open, setOpen] = useState(false)
  const hint = !api ? '仅桌面版可导出独立程序。' : !item ? '请先保存作品。' :
    dirty ? '尚有未保存的修改。可先保存，或仅导出上次保存的版本。' : undefined
  return <div className={'solo-entry solo-' + kind}>
    <button type="button" aria-haspopup="dialog" className={kind === 'pet' ? 'group-control' : undefined}
      disabled={!api || !item || disabled} title={hint} onClick={() => setOpen(true)}>导出独立程序</button>
    {hint && <small>{hint}</small>}
    {open && api && item && <Wizard key={item.id} item={item} kind={kind} api={api} dirty={dirty} close={() => setOpen(false)} />}
  </div>
}

function Inspect({ preview, template }: { preview: Preview; template: Template }) {
  const target = destination(template)
  const { report, manifest, modules } = preview
  const { pet, files, credits } = manifest
  const media = files.filter(f => f.kind !== 'json' && f.key !== manifest.icon)
  const actions = (modules['appearance.json'] as { actions?: Record<string, string[]> } | undefined)?.actions
  return <section className="solo-review" aria-label="成品清单">
    <header><strong>{preview.fileName}</strong><span>约 {bytes(template.bytes + report.payloadBytes)}</span></header>
    <p>{{ full: '完整独立版', ai: 'AI 桌宠', offline: '纯桌宠' }[manifest.preset]} · {pet.name} · v{manifest.edition} · {pet.model ? '含三维模型' : pet.pack ? '二维形象' : '内置形象'} · {media.length} 个媒体文件</p>
    <PublishedLines modules={modules} />
    <p>{pet.persona ? '附公开人设' : '无人设'} · {pet.behavior ? '附行为规则' : '默认行为'}</p>
    <p>动作 · {actions ? Object.keys(actions).join('、') || '模型动画' : '内置动作'}<br />
      快捷入口 · {pet.shortcuts.join('、') || '无'}</p>
    <p>署名与许可 · {credits.join(' / ') || '无附加署名声明'}</p>
    {Object.entries(modules).map(([key, value]) =>
      <details key={key}><summary>检查公开内容 · {key}</summary><pre>{JSON.stringify(value, null, 2)}</pre></details>)}
    {!!media.length && <details><summary>媒体明细</summary>
      <ul>{media.map(f => <li key={f.key}>{f.key} · {bytes(f.length)}</li>)}</ul>
    </details>}
    <ul>{preview.excluded.map(line => <li key={line}>{line}</li>)}</ul>
    {report.missingOptional.includes('systemVoice') && <p className="solo-warning">此模板未接入语音合成。需要合成的台词仍可显示文字，按策略回退到原音。</p>}
    <p>{target?.dependency}。{target?.review}</p>
  </section>
}

function Wizard({ api, item, kind, dirty, close }: Required<Pick<Entry, 'api' | 'item' | 'kind'>> &
  { dirty?: boolean; close(): void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const saving = useRef(false)
  const [initial] = useState<Selection>(() => ({
    source: { kind, id: item.id }, program: item.name, nickname: item.name, edition: '1.0.0',
    audio: true, lines: true, behavior: true, persona: true,
  }))
  const [step, setStep] = useState(1)
  const [input, setInput] = useState(initial)
  const [icon, setIcon] = useState<IconChoice>({ kind: 'default' })
  const [setup, setSetup] = useState<Setup>({})
  const { template, terms } = setup
  const [preview, setPreview] = useState<Preview>()
  const [actionProblem, setProblem] = useState('')
  const problem = setup.error || actionProblem
  const [loading, setLoading] = useState(false)
  const [phase, setPhase] = useState<Phase | 'choosing' | 'cancel' | 'cancelled'>()
  const [saved, setSaved] = useState<Saved>()
  const [retry, setRetry] = useState(0)
  const [useSaved, setUseSaved] = useState(!dirty)
  const [confirmed, setConfirmed] = useState(false)
  const reviewed = terms !== undefined && (!terms || modelReady(terms, input.model))
  const target = destination(template)
  const invalid = fields(input, template)
  const busy = phase !== undefined && phase !== 'cancelled'
  const clear = () => { setPreview(undefined); setProblem(''); setConfirmed(false); setPhase(undefined) }
  const patch = (changes: Partial<Selection>) => { clear(); setInput(old => ({ ...old, ...changes })) }
  const choose = (value: IconChoice) => { clear(); setIcon(value) }

  useEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => el.close()
  }, [])
  useEffect(() => {
    let stale = false
    Promise.all([api.template(), api.terms(initial)]).then(([build, model]) => {
      if (!stale) setSetup({ template: build, terms: model })
    }).catch(error => {
      if (!stale) setSetup({ error: reason(error) || '无法读取运行时模板或模型条款，请重新预检。' })
    })
    return () => { stale = true }
  }, [api, initial, retry])

  useEffect(() => {
    if (!template || !reviewed || !useSaved || invalid) return
    let stale = false
    const timeout = window.setTimeout(() => {
      api.review(input, icon).then(value => {
        if (!stale) setPreview(value)
      }).catch(error => { if (!stale) setProblem(reason(error)) })
    }, 180)
    return () => { stale = true; window.clearTimeout(timeout) }
  }, [api, template, input, icon, reviewed, useSaved, invalid])

  async function pick() {
    setLoading(true)
    try {
      const selection = await api.icon()
      if (selection) choose({ kind: 'local', token: selection.token })
    } catch (error) { setProblem(reason(error)) }
    finally { setLoading(false) }
  }
  async function save() {
    if (!preview || !confirmed || saving.current) return
    saving.current = true
    setPhase('choosing')
    setProblem('')
    const { sourceRevision, manifestDigest, missingOptional, payloadBytes } = preview.report
    try {
      const result = await api.save({ sourceRevision, manifestDigest, accepted: missingOptional },
        value => { if (saving.current) setPhase(previous => previous === 'cancel' ? previous : value) })
      if (result && (result.receipt.manifestDigest !== manifestDigest || result.receipt.payloadBytes !== payloadBytes)) {
        throw new Error('回读凭据与预览不符，请重新检查成品。')
      }
      if (result) { setSaved(result); setPhase(undefined) }
      else setPhase('cancelled')
    } catch (error) {
      if (reason(error) === '已取消导出') setPhase('cancelled')
      else { setPhase(undefined); setProblem(reason(error)) }
    } finally { saving.current = false }
  }
  function cancel() {
    if (saving.current) setPhase('cancel')
    else close()
    void api.cancel().catch(error => setProblem(reason(error)))
  }
  function refresh() {
    clear()
    setSetup({})
    setStep(1)
    setRetry(v => v + 1)
  }

  return <dialog className="solo-export" ref={dialog} aria-labelledby="solo-title"
    onCancel={event => { event.preventDefault(); event.stopPropagation(); cancel() }}>
    <header>
      <h2 id="solo-title">导出独立程序</h2>
      <div className="solo-head-right">
        <span>{saved ? '完成' : step + ' / 3'}</span>
        <button type="button" className="solo-close" aria-label="关闭导出"
          disabled={phase === 'cancel' || loading} onClick={cancel}>×</button>
      </div>
    </header>
    <div className="solo-details">
      {saved ? <>
        <h3>已生成 {preview?.fileName}</h3><p>{saved.path}</p>
        <p>{bytes(saved.bytes)} · {signatureLabel(saved)} · {target?.dependency}</p>
        <p>{target?.share}程序未自动启动。</p>
        <button onClick={() => void api.reveal().catch(error => setProblem(reason(error)))}>打开所在目录</button>
      </> : <>
        {step === 1 && <>
          <div className="solo-origin">
            <Fairy target="solo-export" revision={retry} appearance={item.appearance} packId={item.packId}
              modelSettings={item.modelSettings ?? undefined} size={94} pose="idle" still />
            <div><strong>{kind === 'work' ? '已保存作品' : '当前精灵'} · {item.name}</strong><p>{item.id}</p>
              <small>只包含一个永久身份。{target?.dependency}</small></div>
          </div>
          {dirty && <label><input type="checkbox" checked={useSaved} onChange={e => { clear(); setUseSaved(e.target.checked) }} />
            仅使用上次保存的版本，不含当前草稿</label>}
          <div className="solo-fields">
            <label>程序名<input value={input.program} required maxLength={48} onChange={e => patch({ program: e.target.value })} /></label>
            <label>精灵昵称<input value={input.nickname} required maxLength={12} onChange={e => patch({ nickname: e.target.value })} /></label>
            <label>版本<input value={input.edition} required placeholder="1.0.0" onChange={e => patch({ edition: e.target.value })} /></label>
          </div>
          {target && <p>文件名 · {input.program}{target.suffix}</p>}
          {terms && <ModelConsent terms={terms} value={input.model} update={model => patch({ model })} />}
          <fieldset disabled={loading || !template}><legend>程序图标</legend>
            <div className="solo-choices">
              <label><input type="radio" name="icon" checked={icon.kind === 'default'} onChange={() => choose({ kind: 'default' })} />默认</label>
              <label><input type="radio" name="icon" checked={icon.kind === 'portrait'} onChange={() => {
                try { choose(portrait(item)) } catch (error) { setProblem(reason(error)) }
              }} />可分发头像</label>
              <button onClick={pick}>{icon.kind === 'local' ? '更换 PNG' : '选择本地 PNG'}</button>
              {preview && <><FinalIcon png={preview.icon.png} />
                <small>{preview.icon.transparent ? '含透明区域' : '不透明背景'}</small></>}
            </div>
          </fieldset>
        </>}
        {step === 2 && <>
          <h3>选择能力和公开内容</h3>
          <fieldset className="solo-presets"><legend>接收方可用功能</legend>
            <label><input type="radio" name="preset" checked={!input.preset || input.preset === 'offline'}
              onChange={() => patch({ preset: 'offline' })} />纯桌宠 · 离线动作、台词和原音，无需账号</label>
            <label><input type="radio" name="preset" checked={input.preset === 'ai'}
              disabled={!['chat', 'memory', 'networkVoice'].every(feature => template?.capabilities.some(c => c === feature))}
              onChange={() => patch({ preset: 'ai' })} />AI 桌宠 · 聊天、记忆与语音，需接收方配置服务</label>
            <label><input type="radio" name="preset" checked={input.preset === 'full'}
              disabled={!['chat', 'memory', 'networkVoice', 'follow', 'autoStart', 'quota', 'work'].every(feature => template?.capabilities.some(c => c === feature))}
              onChange={() => patch({ preset: 'full' })} />完整独立版 · 另含跟随、登录启动、额度及工作状态，需接收方授权</label>
            <small>本机朗读需在设置中开启。聊天、记忆及联网语音初始关闭，接收者单独配置和授权。</small>
          </fieldset>
          <div className="solo-choices">{(Object.keys(options) as (keyof typeof options)[]).map(key =>
            <label key={key}><input type="checkbox" checked={input[key]} onChange={e => patch({ [key]: e.target.checked })} />{options[key]}</label>)}</div>
          <small>取消「台词」会移除台词库、关联语音、部位短句、台词引用和组合动作对白。独立动作音效由「原音」控制。</small>
          {api.actions && <ActionPicker read={api.actions} saved={item.shortcuts ?? []} input={input} patch={patch} />}
          {preview && template && <Inspect preview={preview} template={template} />}
        </>}
        {step === 3 && preview && <>
          <h3>保存 {preview.fileName}</h3>
          <p>接收方看到的昵称为「{preview.manifest.pet.name}」。现有精灵和会话继续运行。</p>
          <PublishedLines modules={preview.modules} />
          <p>选择输出目录，已有同名文件会保留。可另选目录或返回修改程序名。</p>
          <label><input type="checkbox" checked={confirmed} disabled={busy} onChange={e => setConfirmed(e.target.checked)} />
            我已核对公开内容、分发许可、签名提示和功能降级。</label>
          {phase && <p role="status">{phase === 'choosing' ? '请选择保存位置' : phase === 'cancel' ? '正在取消' :
            phase === 'cancelled' ? '已取消导出' : stages[phase]}</p>}
        </>}
        {step < 3 && !problem && !preview && reviewed && useSaved &&
          <p role="status">{invalid || '正在预检…'}</p>}
      </>}
      {problem && <p role="alert">{problem}</p>}
    </div>
    <footer>
      <button disabled={phase === 'cancel' || loading} onClick={cancel}>{saved ? '完成' : busy ? '取消导出' : '取消'}</button>
      {problem && !busy && !saved && <button onClick={refresh}>重新预检</button>}
      {!saved && step > 1 && <button disabled={busy} onClick={() => { setStep(step - 1); setPhase(undefined) }}>上一步</button>}
      {!saved && (step < 3 ? <button className="solo-primary" disabled={!template || !useSaved || !reviewed || loading || !!invalid || (step === 2 && !preview)} onClick={() => setStep(step + 1)}>下一步</button>
        : <button className="solo-primary" disabled={busy || !confirmed} onClick={save}>选择保存位置</button>)}
    </footer>
  </dialog>
}
