import { PartnerAttitudes } from './PartnerAttitudes'
import type { ActionCategory } from '../profiles/actionCategories'
import { QuotaDemo } from './QuotaDemo'
import { useEffect, useState, type ReactNode } from 'react'
import { petLabel, type Profile } from '../profiles/model'
import { AnchorEditor } from './AnchorEditor'
import { presets, sideImpacts } from './physics'
import { abilityFor, currentAbility, standard, type Ability, type Config, type Preferences, type Settings } from './model'
import './settings.css'

interface Props {
  pets: Profile[]
  value: Settings
  refreshTimings?: () => Promise<void>
  save(config: Config): Promise<void>
  pair(a: string, b: string, action: 'pause' | 'resume' | 'clear'): Promise<void>
}

const labels = {
  touchMood: '连戳情绪与摸头安抚', liftMotion: '提起、悬摆与久提表情', propInvites: '慢点道具发起邀约',
  goodnight: '和伙伴道晚安', sleepNest: '打盹时显示睡窝', pinQuota: '固定额度条参与互动',
  perch: '允许停在窗沿', followEdge: '跟随窗口移动', walkEdge: '沿窗自主行走', leap: '允许跨窗短跳', climb: '允许沿边攀爬',
  catch: '允许接住与避让', returnThrow: '允许反抛一次', rescue: '允许飞行救援',
  paused: '暂停这只的互动', fixed: '固定位置', initiate: '主动邀请', respond: '回应伙伴',
  move: '允许社交移动', wander: '自主散步与短访', contact: '允许接触', lift: '允许离地搭乘', threat: '玩闹式威吓',
  desktopRhythm: '在 Windows 桌面估算打字节奏',
  affection: '围观时会争宠', caress: '轻抚与挠痒', gaze: '注视鼠标', flee: '鼠标靠近时偶尔躲开', typing: '跟着敲键盘', escape: '长拖时偶尔挣脱', gravity: '重力与抛掷',
} satisfies Record<Exclude<keyof Preferences, 'temperament' | 'physics' | 'sideImpact'>, string>

const recent: Record<string, string> = {
  greet: '问好', comfort: '原地安慰', welcome: '迎接', watch: '围观', rest: '小憩', threat: '守窝',
  story: '合演剧情', mimic: '模仿', paper: '传纸团', carry: '搭乘', chase: '追逐', snuggle: '蹭蹭',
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
    {value.config.memory && found && <PartnerAttitudes key={other.id} pair={found} sourceId={source.id}
      source={petLabel(source, pets)} partner={petLabel(other, pets)} eventLabels={recent}/>}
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

export type LifePage = 'user' | 'social'

const pointer = ['gaze', 'caress', 'touchMood', 'liftMotion', 'propInvites', 'flee', 'escape', 'gravity'] as const
const keyboard = ['typing', 'desktopRhythm'] as const
const personal = [...pointer, ...keyboard, 'sleepNest', 'pinQuota', 'physics', 'sideImpact', 'perch', 'followEdge', 'walkEdge', 'leap', 'climb'] as const

function PetPreferenceFields({ page, pref, update, desktopRhythm, children, category }: {
  category?: ActionCategory
  page: LifePage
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
  if (page === 'user' && category === 'daily') return <>
    <h3>自主活动</h3>
    {toggles('wander', 'sleepNest')}
    <p>散步需在「伙伴互动」允许社交移动，同时开启小屋的桌面互动。</p>
  </>
  const physical = category === 'physics'
  if (page === 'user') return <>
    {!physical && <>
    <h3>鼠标与拖动</h3>
    {toggles(...pointer.filter(id => !category || id !== 'gravity'))}
    {pref.touchMood && <p>分开轻点身体或挠痒，摸头可安抚。双击仍可聊天，情绪只在本次出场中短暂保留。</p>}
    {pref.liftMotion && <p>提起后可停住或来回轻晃。精确摆放、固定、减动和兼容窗口仍用原有拖动。</p>}
    {pref.propInvites && <p>需要已发布并放在快捷栏的道具剧情。空闲时慢点两次同一道具，等它主动递出。</p>}
    </>}
    {!category && toggles('sleepNest')}
    {physical && <><h3>抛掷与停靠</h3>{toggles('gravity')}</>}
    {category !== 'touch' && <>
    <QuotaDemo />
    {toggles('pinQuota')}
    {pref.pinQuota && <p>额度条全程点透。可将精灵拖到条上方松开，或在精灵右键菜单中轻敲。关闭此项或撤销额度来源即可撤掉。</p>}
    <details>
      <summary>窗口地形 · Windows</summary>
      <p>开启后只在本机读取可见窗口的几何和遮挡顺序。拖动单只精灵时按提示轻放在窗口上沿或下沿，右键可坐下、站立或离开。按住 Shift 拖动可跳过停靠。固定、兼容窗口、降低动态效果或不支持定位时保持原位。其他平台仅可预演。</p>
      {toggles('perch')}
      {pref.perch && <>
        {toggles('followEdge', 'walkEdge', 'climb', 'leap')}
        <p>跟随只在窗口移动时生效。自主行走会沿静止窗沿来回走。关闭自主行走也可右键选择向左或向右走一次。停步、坐下或站立后，重新指定方向或拖放才会再走。</p>
      </>}
      <TerrainDemo />
    </details>
    {pref.gravity && <>
      {!physical && <h3>桌面物理</h3>}
      <label>抛掷预设<select value={pref.physics ?? 'normal'} onChange={e =>
        update({ physics: e.target.value as Preferences['physics'] })}>
        {Object.entries(presets).map(([id, preset]) => <option key={id} value={id}>{preset.name}</option>)}
      </select></label>
      <label>抛到屏幕侧边时<select value={pref.sideImpact ?? 'bounce'} onChange={e =>
        update({ sideImpact: e.target.value as Preferences['sideImpact'] })}>
        {Object.entries(sideImpacts).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
      </select></label>
      <p>侧碰选择从本只下一次快抛生效，慢拖吸附和手动贴边单独设置。轻放下落，按住 Shift 或拖名牌可精确放置。固定、减动、分身共窗和不支持定位时停用。只在拖动时取样，不保存轨迹。</p>
    </>}
    </>}
    {!physical && <>
    {pref.caress && <p>松开鼠标，在原件头顶或身体上来回轻划。仅在当前窗口内识别，不保存轨迹。</p>}
    {pref.fixed && <p>「精灵间互动」已固定位置，躲开和挣脱暂时停用。</p>}
    {pref.escape && !pref.fixed && <p>按住 Shift 或拖动快捷菜单名牌可防止挣脱。</p>}
    <h3 className="life-divider">键盘响应</h3>
    {desktopRhythm ? toggles(...keyboard) : toggles('typing')}
    <p>「跟着敲键盘」只响应小屋内普通文本框和搜索框的匿名输入节奏。</p>
    {desktopRhythm && <p>桌面估算默认关闭，仅在小屋失焦后根据系统活动时间和指针是否静止判断。
      滚动滚轮、点击鼠标也可能触发。不读取按键、文本或窗口标题，不保存鼠标轨迹。</p>}
    </>}
  </>
  return <>
    <div className="life-row">
      <h3>自主活动</h3>
      <label>性格<select aria-label="性格" value={pref.temperament} onChange={e =>
        update({ temperament: e.target.value as Preferences['temperament'] })}>
        <option value="calm">沉稳</option><option value="playful">活泼好玩</option>
        <option value="shy">胆小</option><option value="brave">勇敢</option>
      </select></label>
    </div>
    {category === 'partners' ? toggles('paused', 'fixed', 'move') : toggles('paused', 'fixed', 'move', 'wander')}
    <p>固定位置会停用自动移动，包括躲开和挣脱。临时分身共用原件的设置。</p>
    <h3 className="life-divider">伙伴互动</h3>
    {toggles('initiate', 'respond', 'contact', 'lift', 'threat', 'affection', 'goodnight')}
    {pref.goodnight && <p>两只都开启社交和晚安后，附近一位允许主动邀请的伙伴可以向允许回应的熟睡精灵道晚安。不会播放语音或改变关系分。</p>}
    {toggles('catch', 'returnThrow', 'rescue')}
    {(pref.catch || pref.returnThrow || pref.rescue) && <p>双方都要允许社交移动并开启对应玩法。实际接住需要双方同意接触、设置形象接点。双方允许反抛时最多回抛一次。救援还需开启互动记忆、低空搭乘实验和双方离地许可，熟悉的伙伴必须会飞且承重足够。被抛的一方还需在用户互动开启重力。</p>}
    {pref.affection && <p>社交开启时，看到伙伴被摸头可能会撒娇。摸摸它就能哄好，忙着没回应也会自己消气。</p>}
    {children}
  </>
}

interface PetLifeProps extends Pick<Props, 'value' | 'save'> {
  category?: ActionCategory
  roster?: Profile[]
  pet: Profile
  readOnly?: boolean
  onPending(page?: LifePage): void
  children(user: ReactNode, social: ReactNode): ReactNode
  onBusy(busy: boolean): void
}

export function PetLifeSettings(props: PetLifeProps) {
  return <PetLifeEditor key={props.pet.id} {...props} />
}

function changed<T extends object>(original: T, next: T) {
  return (Object.keys(next) as (keyof T)[]).some(k => original[k] !== next[k]) ? next : undefined
}

function PetLifeEditor({ pet, value, save, onPending, onBusy, readOnly, children, category, roster }: PetLifeProps) {
  const [sourceId, choose] = useState('')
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
  // A bad anchor must be fixed on the social page even if both pages have changes.
  const pending = draft?.ability ? 'social'
    : draft?.pref && (personal.some(key => pref[key] !== original[key]) ? 'user' : 'social')
  useEffect(() => { onPending(pending) }, [onPending, pending])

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

  // Both views edit one config revision. Never mount a separate draft per tab.
  function view(page: LifePage) {
    const social = page === 'social'
    const sources = roster?.filter(p => p.id !== pet.id && p.enabled && config.pets[p.id]) ?? []
    const from = sources.some(p => p.id === sourceId) ? config.pets[sourceId] : undefined
    const field = social && category === 'partners' ? 'temperament'
      : !social && category === 'physics' ? 'physics' : undefined
    const names = { calm: '沉稳', playful: '活泼好玩', shy: '胆小', brave: '勇敢' }
    const show = (p: Preferences) => field === 'temperament' ? names[p.temperament] : presets[p.physics ?? 'normal'].name
    return <section className="life-settings pet-life-settings" aria-label={social ? '伙伴偏好' : '用户互动偏好'}>
      {social && config.mode === 'off' && <p>小屋已关闭社交，伙伴互动和自主散步暂时停用，仍可开启与你的互动。</p>}
      <fieldset disabled={busy || readOnly || conflict}>
        {field && !!sources.length && <details className="action-copy" key={field}>
          <summary>复制{social ? '原有性格' : '抛掷预设'}</summary>
          <p>仅调整这一项，不复制开关、权限、接点或伙伴关系。</p>
          <label>预设来源<select value={from ? sourceId : ''} onChange={e => choose(e.target.value)}>
            <option value="">选择原件…</option>
            {sources.map(p => <option key={p.id} value={p.id}>{petLabel(p, roster!)}</option>)}
          </select></label>
          {from && (field === 'temperament' || from.physics) && <>
            <p>{show(pref)} → {show(from)}</p>
            <button type="button" disabled={field === 'temperament' ? pref.temperament === from.temperament
              : (pref.physics ?? 'normal') === from.physics} onClick={() => {
              const next = field === 'temperament' ? { temperament: from.temperament } : { physics: from.physics }
              update({ ...pref, ...next }, draft?.ability)
              choose('')
            }}>复制到互动草稿</button>
          </>}
          {field === 'physics' && from?.sideImpact && <>
            <p>快速侧碰 · {sideImpacts[pref.sideImpact ?? 'bounce']} → {sideImpacts[from.sideImpact]}</p>
            <button type="button" disabled={(pref.sideImpact ?? 'bounce') === from.sideImpact} onClick={() => {
              update({ ...pref, sideImpact: from.sideImpact }, draft?.ability)
              choose('')
            }}>仅复制快速侧碰到互动草稿</button>
          </>}
          {field === 'physics' && from && !from.physics && !from.sideImpact && <p>来源没有保存抛掷预设或快速侧碰。</p>}
        </details>}
        <PetPreferenceFields category={category} page={page} pref={pref} update={patch => update({ ...pref, ...patch }, draft?.ability)}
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
      {invalidNode && <p role="alert">三维节点名最多可用 96 个 UTF-8 字节，请在「精灵间互动」展开形象能力与接点修改。</p>}
      <div className="life-row life-actions">
        <button type="button" className="life-save" disabled={!dirty || busy || readOnly || conflict || invalidNode}
          onClick={() => void apply()}>保存互动偏好</button>
        {dirty && <button type="button" disabled={busy}
          onClick={() => { setDraft(undefined); setError('') }}>
          {conflict ? '放弃草稿并载入最新偏好' : '放弃互动修改'}</button>}
        <span className="save-scope-badge">独立保存</span>
        <span role="status">{notice || (category ? '同时保存该原件各分类的互动偏好' : '同时保存两个互动子页的偏好')}</span>
      </div>
      {conflict && !busy
        ? <p role="alert">{changedLook ? '形象已切换，无法保存原接点。' : '互动设置已在别处更新。'}请核对草稿并载入最新偏好后再修改。</p>
        : error && <p role="alert">{error}</p>}
    </section>
  }
  return children(view('user'), view('social'))
}

function FrameStats({ timings, refresh }: {
  timings: NonNullable<Settings['timings']>; refresh?: () => Promise<void>
}) {
  const { paired, unpaired, p50, p95, max, last } = timings
  return <details className="life-album">
    <summary>跨窗起播偏差 · {paired} 段</summary>
    <p>取本次运行最近 128 个有画面回报的分段。按两窗首帧出现的时间差估算，另有 {unpaired} 段只有单窗回报，未计入分布。</p>
    {last ? <>
      <p>中位数 {p50} ms · P95 {p95} ms · 最大 {max} ms</p>
      <p>最近一段计划在第 {last.planned} ms 开始，两窗首帧分别在第 {last.frames[0]} 和 {last.frames[1]} ms 出现，相差 {last.skew} ms。</p>
    </> : <p>等待两只桌面精灵完成一次相遇。小屋预演不会产生记录。</p>}
    {refresh && <button type="button" onClick={() => void refresh()}>刷新起播统计</button>}
  </details>
}

export function DesktopLifeSettings({ pets, value, save, pair, refreshTimings }: Props) {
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
      <p>在精灵卡片「设置 → 互动」中，打开「用户互动」调整鼠标和键盘响应，打开「精灵间互动」调整性格、伙伴权限与接点。</p>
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
    {value.timings && <FrameStats timings={value.timings} refresh={refreshTimings} />}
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


function TerrainDemo() {
  const [step, seek] = useState(0)
  const [pose, setPose] = useState<'stand' | 'sit'>('stand')
  const [bottom, setBottom] = useState(false)
  const [position, setPosition] = useState(0)
  const poses = [[43, 74], [43, 42], [56, 42], [107, 10], [145, 54], [145, 88]]
  const [start, edge] = poses[step]!
  const x = step === 1 ? start! + position : start!
  const attached = step === 1 || step === 2 || step === 4
  const sitting = attached && pose === 'sit'
  const y = attached && bottom ? 96 : edge!
  return <div>
    <div role="img" aria-label="只用模拟矩形的窗沿预演" style={{ position: 'relative', width: 220, height: 108 }}>
      <span style={{ position: 'absolute', left: step >= 2 ? 42 : 29, top: 42, width: 58, height: 54, borderRadius: 3, background: '#a4c9cc' }} />
      {step !== 5 && <span style={{ position: 'absolute', left: 130, top: 54, width: 76, height: 42, borderRadius: 3, background: '#e4caab' }} />}
      <span style={{ position: 'absolute', left: x - 6, top: y - (sitting ? 12 : 18), width: 12, height: 12, borderRadius: '50%', background: '#315771' }} />
      <span style={{ position: 'absolute', left: x - (sitting ? 0 : 4), top: y - (sitting ? 3 : 7),
        border: '3px solid #315771', borderTopRightRadius: 4, borderBottom: 0, borderLeft: 0, width: 9, height: 8 }} />
    </div>
    <label>模拟支撑<select value={bottom ? 'bottom' : 'top'} onChange={e => { setBottom(e.target.value === 'bottom'); seek(1) }}>
      <option value="top">上沿</option><option value="bottom">下沿</option>
    </select></label>
    <label>模拟姿势<select value={pose} onChange={e => { setPose(e.target.value === 'sit' ? 'sit' : 'stand'); seek(1) }}>
      <option value="stand">站立</option><option value="sit">坐下</option>
    </select></label>
    <label>模拟沿窗位置
      <input type="range" min="-6" max="34" value={position} onChange={e => {
        setPosition(Number(e.target.value))
        setPose('stand')
        seek(1)
      }} />
    </label>
    <label>模拟窗口预演 · {['靠近', '攀爬停靠', '跟随', '跨窗跳跃', '着陆', '窗口消失'][step]}
      <input type="range" min="0" max="5" value={step} onChange={e => seek(Number(e.target.value))} />
    </label>
  </div>
}
