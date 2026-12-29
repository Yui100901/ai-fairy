import { useEffect, useState, type ReactNode } from 'react'
import { petLabel, type Profile } from '../profiles/model'
import { AnchorEditor } from './AnchorEditor'
import { abilityFor, currentAbility, standard, type Ability, type Config, type Preferences, type Settings } from './model'
import './settings.css'

interface Props {
  pets: Profile[]
  value: Settings
  save(config: Config): Promise<void>
  pair(a: string, b: string, action: 'pause' | 'resume' | 'clear'): Promise<void>
}

const labels = {
  paused: '暂停这只的互动', fixed: '固定位置', initiate: '主动邀请', respond: '回应伙伴',
  move: '允许社交移动', wander: '自主散步与短访', contact: '允许接触', lift: '允许离地搭乘', threat: '玩闹式威吓',
  desktopRhythm: '在 Windows 桌面估算打字节奏',
  affection: '围观时会争宠', caress: '轻抚与挠痒', gaze: '注视鼠标', flee: '鼠标靠近时偶尔躲开', typing: '跟着敲键盘', escape: '长拖时偶尔挣脱',
} satisfies Record<Exclude<keyof Preferences, 'temperament'>, string>

const recent: Record<string, string> = {
  greet: '问好', welcome: '迎接', watch: '围观', rest: '小憩', threat: '守窝',
  mimic: '模仿', paper: '传纸团', carry: '搭乘', chase: '追逐', snuggle: '蹭蹭',
  fly: '伴飞', warn: '守窝', retreat: '让路', counter: '回敬', tease: '假动作',
}

function Exclusions({ areas, change }: { areas: number[][]; change(areas: number[][]): void }) {
  return <details className="life-areas">
    <summary>活动禁区 · {areas.length} / 16</summary>
    <p>每块屏幕以工作区左上角为原点，单位为逻辑像素。自动移动会避开这些矩形。</p>
    {areas.map((area, index) => <div className="life-row" key={index}>
      {['左边距', '上边距', '宽度', '高度'].map((name, axis) => <label key={name}>{name}
        <input type="number" aria-label={'禁区 ' + (index + 1) + ' ' + name}
          value={Number.isFinite(area[axis]) ? area[axis] : ''} min={0} max={1_000_000} step="any"
          onChange={event => {
            const next = area.slice()
            next[axis] = event.target.valueAsNumber
            change(areas.map((row, i) => i === index ? next : row))
          }} />
      </label>)}
      <button type="button" aria-label={'移除禁区 ' + (index + 1)}
        onClick={() => change(areas.filter((_, i) => i !== index))}>移除</button>
    </div>)}
    <button type="button" disabled={areas.length >= 16}
      onClick={() => change([...areas, [0, 0, 160, 120]])}>添加禁区</button>
  </details>
}

function Partners({ pets, source, value, run }: {
  pets: Profile[]
  source: Profile
  value: Settings
  run: (partner: string, action: 'pause' | 'resume' | 'clear') => void
}) {
  const [target, select] = useState<string>()
  const [confirm, setConfirm] = useState<string>()
  const others = pets.filter(p => p.id !== source.id)
  const other = others.find(p => p.id === target) ?? others[0]
  if (!other) return <p>再添加一只独立精灵，就能管理它们之间的关系。</p>
  const found = value.pairs.find(({ a, b }) => (a === source.id && b === other.id) ||
    (b === source.id && a === other.id))
  const score = found?.score ?? 0
  const stage = score >= 6 ? '亲密' : score >= 3 ? '熟悉' : '初识'
  return <>
    <div className="life-row">
      <label>选择伙伴<select value={other.id} onChange={event => {
        setConfirm(undefined)
        select(event.target.value)
      }}>
        {others.map(p => <option key={p.id} value={p.id}>{petLabel(p, pets)}</option>)}
      </select></label>
      <strong>{stage} · {score} / 6</strong>
      <button type="button" onClick={() => run(other.id, found?.paused ? 'resume' : 'pause')}>
        {found?.paused ? '恢复这对' : '暂停这对'}</button>
      {found && (confirm !== other.id
        ? <button type="button" onClick={() => setConfirm(other.id)}>清除这对记录</button>
        : <>
          <button type="button" className="life-danger" onClick={() => {
            setConfirm(undefined)
            run(other.id, 'clear')
          }}>确认清除</button>
          <button type="button" onClick={() => setConfirm(undefined)}>保留记录</button>
        </>)}
    </div>
    <p>{found?.recent.length ? '近期相遇 · ' + found.recent.map(id =>
      Object.hasOwn(recent, id) ? recent[id] : '互动').join('、') : '还没有共同经历。'}</p>
    {found && !!found.cards?.length && <details className="life-album">
      <summary>伙伴纪念卡 · {found.cards.length} 张</summary>
      <ul>{found.cards.map(card => {
        const first = (card.reversed ? found.b : found.a) === source.id
        const actor = petLabel(first ? source : other, pets)
        const partner = petLabel(first ? other : source, pets)
        const date = String(card.day).replace(/^(\d{4})(\d{2})(\d{2})$/, '$1.$2.$3')
        return <li key={card.event}>
          <small>{date} · 第一次{recent[card.event] ?? '互动'}</small>
          {card.event === 'paper' ? partner + ' 接住了 ' + actor + ' 的纸团' :
            card.event === 'counter' ? partner + ' 勇敢地回应了 ' + actor :
            actor + ' 和 ' + partner + ' 一起' + (recent[card.event] ?? '玩耍')}
        </li>
      })}</ul>
      <p>纪念卡仅保存在本机，清除这对记录会一并移除。</p>
    </details>}
  </>
}

function PetPreferenceFields({ pref, update, desktopRhythm, children }: {
  pref: Preferences
  update(patch: Partial<Preferences>): void
  desktopRhythm?: boolean
  children?: ReactNode
}) {
  function toggles(...keys: (keyof typeof labels)[]) {
    return <div className="life-grid">
      {keys.map(id => <label key={id}>
        <input type="checkbox" checked={!!pref[id]} onChange={e => update({ [id]: e.target.checked })} />
        {labels[id]}
      </label>)}
    </div>
  }
  return <>
    <div className="life-row life-divider">
      <h4>自主活动与伙伴</h4>
      <label>性格<select value={pref.temperament} onChange={e =>
        update({ temperament: e.target.value as Preferences['temperament'] })}>
        <option value="calm">沉稳</option><option value="playful">活泼好玩</option>
        <option value="shy">胆小</option><option value="brave">勇敢</option>
      </select></label>
    </div>
    {toggles('paused', 'fixed', 'initiate', 'respond', 'move', 'wander', 'contact', 'lift', 'threat')}
    {children}
    <h4>与你互动</h4>
    {toggles('gaze', 'flee', 'typing', 'escape', 'caress', 'affection')}
    {pref.affection && <p>社交开启时，看到伙伴被摸头可能会撒娇。摸摸它就能哄好，忙着没回应也会自己消气。</p>}
    {pref.caress && <p>松开鼠标，在原件头顶或身体上来回轻划。仅在当前窗口内识别，不保存轨迹。</p>}
    <p>「跟着敲键盘」仅响应小屋内普通文本框和搜索框的匿名节奏。按住 Shift 或拖动快捷菜单名牌可防止挣脱。</p>
    {desktopRhythm === true && <>
      {toggles('desktopRhythm')}
      <p>桌面估算默认关闭，可独立开启。仅在小屋失去焦点后，根据系统最近活动时间的变化和鼠标指针是否静止粗略判断打字节奏。
        滚动滚轮、点击鼠标也可能触发。不读取按键、文本或窗口标题，不保存鼠标轨迹。</p>
    </>}
    <p>固定位置会停用所有自动移动，包括躲开和挣脱。临时分身共用原件的设置。</p>
  </>
}

interface PetLifeProps extends Pick<Props, 'value' | 'save'> {
  pet: Profile
  readOnly?: boolean
  onDirty(dirty: boolean): void
  onBusy(busy: boolean): void
}

export function PetLifeSettings(props: PetLifeProps) {
  return <PetLifeEditor key={props.pet.id} {...props} />
}

function changed<T extends object>(original: T, next: T) {
  return (Object.keys(next) as (keyof T)[]).some(k => original[k] !== next[k]) ? next : undefined
}

function PetLifeEditor({ pet, value, save, onDirty, onBusy, readOnly }: PetLifeProps) {
  const [draft, setDraft] = useState<{ revision: number; pref?: Preferences; ability?: Ability }>()
  const [editing, edit] = useState(false)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const { config } = value
  const original = config.pets[pet.id] ?? standard
  const pref = draft?.pref ?? original
  const ability = draft?.ability ?? config.abilities[pet.id] ?? abilityFor(pet)
  const dirty = !!draft
  const changedLook = !!draft?.ability && draft.ability.look !== (pet.packId ?? pet.appearance)
  const conflict = dirty && (draft.revision !== config.revision || changedLook)
  const invalidNode = !!draft?.ability && new TextEncoder().encode(draft.ability.node).length > 96
  useEffect(() => { onDirty(dirty) }, [onDirty, dirty])

  function update(next: Preferences, point?: Ability) {
    if (busy || readOnly || conflict) return
    setNotice('')
    setError('')
    const updated = changed(original, next)
    const anchor = point && changed(currentAbility(config, pet), point)
    setDraft(updated || anchor ? { revision: config.revision, pref: updated, ability: anchor } : undefined)
  }

  async function apply() {
    if (!draft || busy || readOnly || conflict || invalidNode) return
    setBusy(true)
    onBusy(true)
    setError('')
    try {
      await save({
        ...config,
        pets: draft.pref ? { ...config.pets, [pet.id]: draft.pref } : config.pets,
        abilities: draft.ability ? { ...config.abilities, [pet.id]: draft.ability } : config.abilities,
      })
      setDraft(undefined)
      setNotice('已保存互动偏好')
    } catch {
      setError('互动偏好未保存。草稿已保留，请检查最新设置后重试。')
    } finally {
      setBusy(false)
      onBusy(false)
    }
  }

  return <section className="life-settings pet-life-settings" aria-label="互动偏好">
    <h3>互动偏好</h3>
    <p>点击「保存互动偏好」，一并保存这只精灵的偏好、形象能力与接点。底部的「保存」只处理其他设置。</p>
    {config.mode === 'off' && <p>小屋已关闭社交，伙伴互动和自主散步暂时停用，仍可开启与你的互动。</p>}
    <fieldset disabled={busy || readOnly || conflict}>
      <PetPreferenceFields pref={pref} update={patch => update({ ...pref, ...patch }, draft?.ability)}
        desktopRhythm={value.desktopRhythm}>
        <button type="button" aria-expanded={editing} onClick={() => edit(!editing)}>
          {editing ? '收起形象能力与接点' : '编辑形象能力与接点'}
        </button>
        {editing && <>
          <p>接点以已保存的形象为准。如需换装，请先保存新形象，再重新标注接点。</p>
          <AnchorEditor pet={pet} value={ability} change={point => update(pref, point)} />
        </>}
      </PetPreferenceFields>
    </fieldset>
    {invalidNode && <p role="alert">三维节点名最多可用 96 个 UTF-8 字节，请展开「形象能力与接点」修改。</p>}
    <div className="life-row life-actions">
      <button type="button" className="life-save" disabled={!dirty || busy || readOnly || conflict || invalidNode}
        onClick={() => void apply()}>保存互动偏好</button>
      {dirty && <button type="button" disabled={busy}
        onClick={() => { setDraft(undefined); setError('') }}>
        {conflict ? '放弃草稿并载入最新偏好' : '放弃互动修改'}</button>}
      {notice && <span role="status">{notice}</span>}
    </div>
    {conflict && !busy
      ? <p role="alert">{changedLook ? '形象已切换，无法保存原接点。' : '互动设置已在别处更新。'}请核对草稿并载入最新偏好后再修改。</p>
      : error && <p role="alert">{error}</p>}
  </section>
}

export function DesktopLifeSettings({ pets, value, save, pair }: Props) {
  const [draft, set] = useState<Config>()
  const [source, selectSource] = useState<string>()
  const [busy, lock] = useState(false)
  const [error, fail] = useState('')
  const [notice, tell] = useState('')
  const config = draft ?? value.config
  const pet = pets.find(p => p.id === source) ?? pets[0]
  const conflict = config.revision !== value.config.revision
  const invalidArea = config.exclusions.some(area => area.length !== 4 ||
    area.some((n, i) => !Number.isFinite(n) || n < 0 || n > 1_000_000 || (i >= 2 && !n)))
  const until = value.config.pauseUntil * 1000
  const [, refresh] = useState(0)
  useEffect(() => {
    const remaining = until - Date.now()
    if (remaining <= 0) return
    const timer = window.setTimeout(() => refresh(n => n + 1), Math.min(remaining + 100, 2_147_000_000))
    return () => window.clearTimeout(timer)
  }, [until])
  const paused = until > Date.now()

  function clear() { tell(''); fail('') }
  function change(patch: Partial<Config>) {
    clear()
    set({ ...config, ...patch })
  }
  async function apply(action: () => Promise<void>, message: string) {
    if (busy || conflict || invalidArea) return
    lock(true)
    clear()
    try {
      await action()
      set(undefined)
      tell(message)
    } catch {
      fail('未能应用更改。请检查最新设置后重试。')
    } finally { lock(false) }
  }

  return <section className="life-settings" aria-label="桌面互动">
    <fieldset disabled={busy}>
      <div className="life-row">
        <h3>桌面互动</h3>
        <label>社交频率<select value={config.mode} onChange={e => change({ mode: e.target.value as Config['mode'] })}>
          <option value="off">关闭社交</option><option value="quiet">安静</option>
          <option value="daily">日常</option><option value="lively">活泼</option>
        </select></label>
        <button type="button" disabled={!!draft} onClick={() => void apply(() => save({
          ...config, pauseUntil: paused ? 0 : Math.floor(Date.now() / 1000) + 1800,
        }), paused ? '已恢复互动' : '已暂停全部互动')}>{paused ? '恢复互动' : '全部暂停 30 分钟'}</button>
      </div>
      <p>{paused ? '暂停至 ' + new Date(until).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }) + '。' : ''}
        关闭社交后停止伙伴互动和自主散步，仍可单独开启与你的互动。</p>
      <div className="life-grid">
        <label><input type="checkbox" checked={config.memory} onChange={e => change({ memory: e.target.checked })} />
          在本机记住共同经历</label>
        <label><input type="checkbox" checked={config.reduced} onChange={e => change({ reduced: e.target.checked })} />
          减动，仅保留原地社交</label>
        <label><input type="checkbox" checked={config.experimental} onChange={e => change({ experimental: e.target.checked })} />
          低空搭乘实验</label>
      </div>
      <p>搭乘需要双方许可、匹配的接点和安全路线，默认仅伴飞。</p>
      <p>要设置单只精灵的性格、互动权限或接点，请前往「我的精灵」，在该精灵卡片的设置中选择「互动」。</p>
      <Exclusions areas={config.exclusions} change={exclusions => change({ exclusions })} />
      {invalidArea && <p role="alert">禁区各项须在 0 至 1,000,000 之间，宽高须大于 0。</p>}
      <div className="life-row life-actions">
        <button type="button" className="life-save" disabled={!draft || invalidArea || conflict}
          onClick={() => void apply(() => save(config), '已保存互动设置')}>保存互动设置</button>
        {draft && <button type="button" onClick={() => { set(undefined); clear() }}>
          {conflict ? '放弃更改并载入最新设置' : '撤销未保存的更改'}</button>}
        {draft && !conflict && <span>保存后可操作全局暂停和伙伴关系。</span>}
        {notice && <span role="status">{notice}</span>}
      </div>
      {conflict && <p role="alert">其他窗口已更新互动设置。当前草稿仍在，请先核对再载入最新设置。</p>}
      {error && <p role="alert">{error}</p>}
    </fieldset>
    <fieldset className="life-divider" disabled={busy || !!draft}>
      <div className="life-row">
        <h4>伙伴关系</h4>
        {value.storage && pet && pets.length > 1 && <label>选择精灵
          <select value={pet.id} onChange={e => selectSource(e.target.value)}>
            {pets.map(p => <option key={p.id} value={p.id}>{petLabel(p, pets)}</option>)}
          </select>
        </label>}
      </div>
      {!value.storage ? <p>本机关系列表暂不可用，仍可进行基础互动。</p> : pet &&
        <Partners key={pet.id} pets={pets} source={pet} value={value} run={(other, action) =>
          void apply(() => pair(pet.id, other, action), '已更新伙伴关系')} />}
    </fieldset>
  </section>
}
