import { useEffect, useState } from 'react'
import type { PetId } from '../../../preview/model'
import { load, save, type Edit, type Fact, type Persona, type PrivateProfile } from './api'
import './editor.css'

const fields = [
  ['address', '如何称呼我', 64], ['relationship', '关系', 128],
  ['personality', '性格', 500], ['style', '语言风格', 500], ['boundaries', '相处边界', 500],
  ['instructions', '自定义说明', 1000], ['examples', '示例对话', 1000],
] as const
const empty: Persona = {
  address: '', relationship: '', personality: '', style: '', boundaries: '', instructions: '', examples: '',
}
const templates: [string, Persona][] = [
  ['温柔伙伴', { ...empty, relationship: '一起生活的伙伴', personality: '耐心、体贴', style: '轻松自然，先倾听再建议' }],
  ['探索助手', { ...empty, relationship: '共同探索的搭档', personality: '好奇、细心', style: '直接回答，用简短的例子说明' }],
  ['恢复默认人设', empty],
]
type Commit = (edit: Edit, message: string) => Promise<boolean>

function Confirm({ label, note, confirm, warning = false }: {
  label: string; note: string; confirm: () => Promise<boolean>; warning?: boolean
}) {
  const [review, setReview] = useState(false)
  const style = warning ? 'private-danger' : 'private-primary'
  if (!review) return <button type="button" className={style} onClick={() => setReview(true)}>{label}</button>
  return <div className="private-review" role="group" aria-label={label}>
    <p>{note}</p>
    <div className="private-actions">
      <button type="button" className={style} onClick={async () => {
        if (await confirm()) setReview(false)
      }}>确认{label}</button>
      <button type="button" onClick={() => setReview(false)}>取消</button>
    </div>
  </div>
}

type OnDirty = (dirty: boolean) => void

function PersonaEditor({ original, commit, onDirty }: { original: Persona; commit: Commit; onDirty: OnDirty }) {
  const [draft, set] = useState(original)
  const dirty = fields.some(([key]) => draft[key] !== original[key])
  useEffect(() => { onDirty(dirty) }, [dirty, onDirty])
  return <section>
    <div className="scope-heading">
      <h4>本只人设</h4>
      <span className="save-scope-badge">独立加密保存</span>
    </div>
    <p>选择模板会复制一份到当前草稿。保存后开启新会话，已确认的事实仍保留。</p>
    <div className="private-actions">
      {templates.map(([name, value]) =>
        <button type="button" key={name} onClick={() => set({ ...value })}>{name}</button>)}
    </div>
    {fields.map(([key, label, max]) =>
      <label key={key}>{label}
        {max <= 128
          ? <input type="text" value={draft[key]} maxLength={max} autoComplete="off"
              onChange={e => set({ ...draft, [key]: e.target.value })} />
          : <textarea value={draft[key]} maxLength={max} rows={2}
              onChange={e => set({ ...draft, [key]: e.target.value })} />}
      </label>)}
    <div className="private-actions">
      <button className="private-primary" type="button" disabled={!dirty}
        onClick={() => void commit({ type: 'persona', persona: draft }, '已保存人设，下一轮将从新会话开始。')}>保存人设</button>
      <button type="button" disabled={!dirty} onClick={() => set(original)}>还原草稿</button>
      <Confirm label="换成全新角色" warning
        note="将用上面的草稿建立新角色，永久清空本只原有记忆并关闭记忆。已发送的内容无法撤回。"
        confirm={() => commit({ type: 'fresh', persona: draft }, '已换成全新角色，记忆已关闭。')} />
    </div>
  </section>
}

function localTime(value: number | null | undefined) {
  if (value == null) return ''
  const d = new Date(value)
  if (!Number.isFinite(d.valueOf())) return ''
  return new Date(value - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
}

function FactForm({ fact, facts, commit, close }: {
  fact?: Fact; facts: Fact[]; commit: Commit; close: () => void
}) {
  const [topic, setTopic] = useState(fact?.topic ?? '')
  const [text, setText] = useState(fact?.text ?? '')
  const [tags, setTags] = useState(fact?.tags.join('，') ?? '')
  const [pinned, pin] = useState(!!fact?.pinned)
  const [expires, setExpires] = useState(localTime(fact?.expiresAt))
  const list = [...new Set(tags.split(/[,，、]/).map(tag => tag.trim()).filter(Boolean))]
  const duplicate = facts.find(f => f.id !== fact?.id &&
    (f.topic.toLowerCase() === topic.trim().toLowerCase() || f.text === text.trim()))
  const error = duplicate ? '已有「' + duplicate.topic + '」的主题或事实。请在原条目上纠正。'
    : list.length > 12 || list.some(tag => tag.length > 32) ? '最多 12 个标签，每个最多 32 字。' : ''
  const record = async () => {
    const ok = await commit({
      type: 'put', id: fact?.id, topic: topic.trim(), text: text.trim(), tags: list, pinned,
      source: fact?.source ?? 'manual',
      expiresAt: expires === localTime(fact?.expiresAt) ? fact?.expiresAt ?? null
        : expires ? new Date(expires).valueOf() : null,
    }, fact ? '已纠正这条事实。' : '已记住这条事实。')
    if (ok) close()
  }
  return <div className="private-review">
    <label>主题<input type="text" autoComplete="off" value={topic} maxLength={64}
      placeholder="例如，饮料偏好" onChange={e => setTopic(e.target.value)} /></label>
    <label>事实<textarea value={text} maxLength={200} rows={3} placeholder="简短记录你希望它记住的事"
      onChange={e => setText(e.target.value)} /></label>
    <label>标签（用逗号分隔）<input type="text" autoComplete="off" value={tags}
      onChange={e => setTags(e.target.value)} /></label>
    <label>到期时间（可选）<input type="datetime-local" value={expires}
      onChange={e => setExpires(e.target.value)} /></label>
    <label className="private-check"><input type="checkbox" checked={pinned}
      onChange={e => pin(e.target.checked)} />置顶以优先召回</label>
    {error && <p role="alert">{error}</p>}
    <div className="private-actions">
      <button type="button" className="private-primary" disabled={!topic.trim() || !text.trim() || !!error}
        onClick={() => void record()}>{fact ? '确认纠正' : '确认记住'}</button>
      <button type="button" onClick={close}>取消编辑</button>
    </div>
  </div>
}

function Facts({ data, commit, onDirty }: { data: PrivateProfile; commit: Commit; onDirty: OnDirty }) {
  const [editing, setEditing] = useState<string>()
  useEffect(() => { onDirty(!!editing) }, [editing, onDirty])
  const close = () => setEditing(undefined)
  const { enabled, facts } = data
  return <section>
    <h4>长期记忆 · {enabled ? '已开启' : '已关闭'} · {facts.length} 条</h4>
    <p>新建会话和清空聊天都保留长期事实。关闭后停止新增和召回，仍可查看和删除。删除无法撤回已发送给模型的内容。</p>
    <div className="private-actions">
      {enabled ? <button type="button" onClick={() => void commit({ type: 'enabled', enabled: false }, '已关闭记忆，原条目已保留。')}>关闭记忆</button>
        : <Confirm label="开启记忆" note="只保存你明确确认的事实。此精灵聊天时，预览中的事实可能随问题发给已授权的模型服务。可在每轮发送前停用。"
            confirm={() => commit({ type: 'enabled', enabled: true }, '记忆已开启。')} />}
      {enabled && !editing && <button className="private-primary" type="button" onClick={() => setEditing('new')}>新增事实</button>}
      {facts.length > 0 && <Confirm warning label="全部忘记" note="永久删除本只精灵的全部事实，保留人设和记忆开关。此操作无法撤销。"
        confirm={() => commit({ type: 'clear' }, '本只精灵已忘记全部事实。')} />}
      <Confirm warning label="换空白空间" note="保留已保存的人设，永久清除原空间事实并关闭记忆。确认后无法找回。"
        confirm={() => commit({ type: 'newSpace' }, '已切换空白空间。')} />
    </div>
    {editing === 'new' && <FactForm facts={facts} commit={commit} close={close} />}
    {[...facts].sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt).map(f =>
      <article key={f.id} aria-label={f.topic}>
        <strong>{f.pinned && '置顶 · '}{f.topic}</strong>
        <p className="private-text">{f.text}</p>
        <small>{f.source === 'manual' ? '手动录入' : '对话确认'} · {new Date(f.updatedAt).toLocaleString()}
          {f.tags.length > 0 && ' · ' + f.tags.join('、')}
          {f.expiresAt != null && (f.expiresAt <= Date.now() ? ' · 已过期' : ' · 到期于 ' + new Date(f.expiresAt).toLocaleString())}
        </small>
        {editing === f.id ? <FactForm fact={f} facts={facts} commit={commit} close={close} />
          : <div className="private-actions">
            {enabled && <button type="button" disabled={!!editing} onClick={() => setEditing(f.id)}>纠正</button>}
            {enabled && <button type="button" disabled={!!editing} onClick={() => void commit({
              type: 'put', id: f.id, topic: f.topic, text: f.text, pinned: !f.pinned, source: f.source,
              tags: f.tags, expiresAt: f.expiresAt,
            }, f.pinned ? '已取消置顶。' : '已置顶。')}>{f.pinned ? '取消置顶' : '置顶'}</button>}
            <Confirm warning label="删除" note={'永久删除「' + f.topic + '」这条事实？'}
              confirm={() => commit({ type: 'delete', id: f.id }, '已删除这条事实。')} />
          </div>}
      </article>)}
  </section>
}

interface PrivateProps {
  petId: PetId
  preview: boolean
  embedded?: boolean
  onDirty?: OnDirty
  onBusy?: (busy: boolean) => void
}

function PersonalData({ petId, onDirty, onBusy }: PrivateProps) {
  const [personaDirty, setPersonaDirty] = useState(false)
  const [factDirty, setFactDirty] = useState(false)
  useEffect(() => { onDirty?.(personaDirty || factDirty) }, [personaDirty, factDirty, onDirty])
  const [data, setData] = useState<PrivateProfile>()
  const [busy, setBusy] = useState(true)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const [attempt, refresh] = useState(0)
  useEffect(() => {
    let active = true
    setBusy(true)
    setData(undefined)
    setPersonaDirty(false)
    setFactDirty(false)
    setError('')
    setNotice('')
    load(petId).then(result => {
      if (result.petId !== petId) throw new Error()
      if (active) setData(result)
    }).catch(reason => {
      if (active) setError(typeof reason === 'string' ? reason : '无法读取私人资料。请检查本机存储和系统保管。')
    }).finally(() => { if (active) setBusy(false) })
    return () => { active = false }
  }, [attempt, petId])
  const commit: Commit = async (edit, message) => {
    if (busy || !data) return false
    onBusy?.(true)
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const next = await save(data, edit)
      if (next.petId !== petId || next.revision <= data.revision) throw new Error()
      setData(next)
      setNotice(message)
      return true
    } catch (reason) {
      setError(typeof reason === 'string' ? reason : '未能保存本机资料，请重新读取。')
      return false
    } finally { setBusy(false); onBusy?.(false) }
  }
  return <div aria-busy={busy} spellCheck={false} onKeyDown={e => {
    if (e.key === 'Enter' && e.target instanceof HTMLInputElement && !e.nativeEvent.isComposing) e.preventDefault()
  }}>
    {data && <fieldset disabled={busy}>
      <p>这里只修改本只精灵。人设与记忆单独保存，修改会结束原有会话。关闭设置会放弃未保存的草稿。</p>
      {data.revision === 0 && <label className="private-check">
        <input type="checkbox" checked={data.sessionOnly}
          onChange={e => setData({ ...data, sessionOnly: e.target.checked })} />仅本次使用</label>}
      <p>{data.sessionOnly ? '资料仅保存在内存，退出应用后消失。' : '在本机加密保存，密钥由系统保管。'}</p>
      <PersonaEditor key={'persona-' + data.personaRevision} original={data.persona} commit={commit} onDirty={setPersonaDirty} />
      <Facts key={'facts-' + data.memoryRevision} data={data} commit={commit} onDirty={setFactDirty} />
    </fieldset>}
    {busy && <p role="status">{data ? '保存中…' : '正在读取本机资料…'}</p>}
    {notice && <p role="status">{notice}</p>}
    {error && <div role="alert">{error}
      <button type="button" disabled={busy} onClick={() => refresh(attempt + 1)}>重新读取并放弃草稿</button>
    </div>}
  </div>
}

function PrivateSection(props: PrivateProps) {
  const { petId, preview, embedded } = props
  const [open, toggle] = useState(false)
  const content = preview ? <div>
    <p>浏览器仅显示虚构示例，不能读取或修改本机资料。</p>
    {petId === 'codex' || petId === 'antigravity' ? <><strong>温柔伙伴 · 称呼你为{petId === 'codex' ? '队长' : '老师'}</strong>
    <p>饮料偏好 · {petId === 'codex' ? '无糖茶' : '热可可'}</p></> : <p>尚未设置人设和记忆。</p>}
  </div> : <PersonalData {...props} />
  if (embedded) return <section className="private-editor">{content}</section>
  return <details className="private-editor" onToggle={e => toggle(e.currentTarget.open)}>
    <summary>人设与长期记忆</summary>
    {open && content}
  </details>
}

// A recipient change discards both an in-flight read and all private drafts.
export function PrivateEditor(props: PrivateProps) {
  return <PrivateSection key={props.petId + String(props.preview)} {...props} />
}
