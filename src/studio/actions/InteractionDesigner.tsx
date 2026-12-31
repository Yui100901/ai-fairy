import { useEffect, useLayoutEffect, useState, type ComponentType } from 'react'
import type { ActionId } from '../../appearance/actionProtocol'
import { resolveAction } from '../../appearance/pack'
import { petLabel, type Profile } from '../../profiles/model'
import type { Pack } from '../../wardrobe/Preview'
import { failure } from '../LibraryEditor'
import type { AuthorApi, MediaList } from './api'
import { InteractionMapping } from './InteractionMapping'
import { InteractionStage, type Checks } from './InteractionStage'
import { inspect, matches, modules, rows, type Group, type Target } from './interactionReview'
import './interactionDesigner.css'

const checklist: ActionId[] = [...rows.map(row => row.id), 'core:idle', 'core:dragging']
const partner: ActionId[] = ['duet:give', 'duet:open', 'duet:wave', 'core:idle']
const empty: Checks = new Map()

interface Review { key: string; owner: string; results: Checks; media?: MediaList; error?: string }

function useReview(target: Target | undefined, ids: ActionId[], api: AuthorApi | undefined, revision: number, visible: boolean) {
  const [review, set] = useState<Review>()
  const owner = JSON.stringify([target?.key, target?.packId])
  const key = JSON.stringify([owner, target?.pet?.revision, revision])
  useEffect(() => {
    const pack = target?.packId
    if (!visible || !target || !pack || !api) return
    let cancelled = false
    const results: Checks = new Map()
    const queue = ids.slice()
    // Limit concurrent native metadata calls, and cancel the remaining scan
    // when the author switches actors. No media is decoded for the list.
    async function worker() {
      while (!cancelled && queue.length) {
        const id = queue.shift()!
        try {
          const plan = await resolveAction(pack!, id, { petId: target!.pet?.id, sourceId: 'builtin' })
          if (plan.catalogRevision != null && plan.catalogRevision !== revision)
            throw Error('目录已更新，请重新检查。')
          results.set(id, inspect(plan, target!, id))
        } catch (e) { results.set(id, { status: '缺失或无效', detail: failure(e) }) }
      }
    }
    const load = ids === partner ? Promise.resolve({}) :
      api.media(pack).then(media => ({ media }), reason => ({ error: failure(reason) }))
    void Promise.all([load, worker(), worker(), worker()]).then(([data]) => {
      if (!cancelled) set({ key, owner, results, ...data })
    })
    return () => { cancelled = true }
  }, [api, key, visible, ids])
  return review?.key === key ? review : review?.owner === owner ? { ...review, results: empty } : undefined
}

const recommended: Record<string, string> = {
  'edge-hide': 'hand', 'edge-peek': 'hand', 'edge-show': 'hand',
  'land-soft': 'ground', 'land-hard': 'ground',
  'ledge-sit': 'sit', 'ledge-walk': 'foot', 'ledge-jump': 'foot', 'ledge-climb': 'hand',
  'ledge-hang': 'left-hand、right-hand',
}

interface KitProps {
  onBusy: (busy: boolean) => void
  onDirty: (dirty: boolean) => void
  visible: boolean
}
interface Props extends KitProps {
  api?: AuthorApi
  pets: Profile[]
  packs: Pack[]
  revision: number
  close: () => void
  Kit?: ComponentType<KitProps>
}

export function InteractionDesigner({ api, pets, packs, revision, onBusy, onDirty, visible, close, Kit }: Props) {
  const [kit, openKit] = useState(false)
  const [started, start] = useState(false)
  const [kitDirty, edited] = useState(false)
  const [dirty, lock] = useState(false)
  const [saved, update] = useState(0)
  const [group, select] = useState<Group>('edge')
  const [id, focus] = useState<ActionId>()
  const [chosen, choose] = useState('')
  const [other, pick] = useState('')
  const current = Math.max(saved, revision)
  const active = visible && !kit
  useLayoutEffect(() => { onDirty(dirty || kitDirty) }, [onDirty, dirty, kitDirty])
  const targets: Target[] = [
    ...pets.filter(p => p.enabled && p.packId).map(pet => ({
      pet, packId: pet.packId!, key: 'pet/' + pet.id, label: petLabel(pet, pets),
    })),
    ...packs.map(pack => ({ key: 'pack/' + pack.packId, packId: pack.packId,
      label: '仅检查 · ' + pack.displayName + ' · ' + pack.packId.slice(-6) })),
    ...pets.filter(p => p.enabled && !p.packId).map(pet => ({
      key: 'pet/' + pet.id, pet, label: '内置 · ' + petLabel(pet, pets),
    })),
  ]
  const target = targets.find(t => t.key === chosen) ?? targets[0] ?? { key: 'example', label: '内置示意' }
  const options = targets.filter(t => t.pet && t.key !== target.key)
  const peer = group === 'duo' ? options.find(t => t.key === other) ?? options[0] : undefined
  const report = useReview(target, checklist, api, current, active)
  const second = useReview(peer, partner, api, current, active)
  const checks = report?.results ?? empty
  const list = rows.filter(r => r.group === group)
  const row = list.find(r => r.id === id) ?? list[0]!
  const { atom, info } = row
  const need = list.filter(r => checks.get(r.id)?.status !== '专用素材')
  const loading = !!api && !!target.packId && !report?.results.size
  const match = report?.media
  const result = checks.get(row.id)

  return <div className="as-design" hidden={!visible}>
    <div className="as-design-nav fs-row">
      <button type="button" onClick={close}>返回动作库</button>
      <strong className="fs-grow">按互动设计角色</strong>
      {Kit && <>
        <button type="button" aria-pressed={!kit} onClick={() => openKit(false)}>已有精灵{dirty && ' •'}</button>
        <button type="button" aria-pressed={kit} onClick={() => { start(true); openKit(true) }}>新建与导出{kitDirty && ' •'}</button>
      </>}
    </div>
    {Kit && started && <div className="as-main" hidden={!kit}>
      <Kit onDirty={edited} onBusy={onBusy} visible={kit && visible} />
    </div>}
    <div hidden={kit} className="as-design-grid">
      <aside className="as-library">
        <label>检查对象<select aria-label="检查对象" value={target.key} disabled={dirty}
          onChange={e => choose(e.target.value)}>
          {targets.map(t => <option key={t.key} value={t.key}>{t.label}</option>)}
        </select></label>
        <div className="as-modules">
          {(Object.keys(modules) as Group[]).map(key => <button key={key} type="button"
            disabled={dirty} aria-pressed={group === key} onClick={() => select(key)}>{modules[key]}</button>)}
        </div>
        {loading ? <p role="status">正在核对已保存的播放方案…</p> :
          report && <p>专用动画 {list.length - need.length} / {list.length} · 方向分列，按首个候选判断。</p>}
        <div className="as-items" aria-label="互动制作清单">
          {list.map(item => <button key={item.id} type="button" disabled={dirty}
            aria-pressed={item.id === row.id} onClick={() => focus(item.id)}>
            <strong>{item.atom.name}</strong>
            <span>{checks.get(item.id)?.status ?? '示意'}</span>
            <small>{item.id}{match && !!matches(match, item.atom).length && ' · 有同名建议'}</small>
          </button>)}
        </div>
        {report && need.length > 0 && <details><summary>可补画 {need.length} 项</summary>
          <ul>{need.map(item => <li key={item.id}>{item.atom.name} · {item.anchor}</li>)}</ul>
          <p>方向与通用版可任选制作。已有合适替代时可以保留，不阻塞导入。</p>
        </details>}
      </aside>
      <div className="as-main">
        <section className="as-card">
          <h3>{atom.name} · {row.anchor}</h3>
          <code>{row.id}</code>
          <p>{row.guide}</p>
          {info && <>
            <p>{info.enter} → {info.exit}。建议 {info.frames} 帧，{info.fps} 帧/秒，
              {{ once: '单次', hold: '保持末帧', loop: '循环' }[info.mode]}。可复用 {atom.fallback}。</p>
            {recommended[info.key] && <p>{info.key === 'ledge-hang' ? '悬挂需同时标记' : '建议接点编号'} {recommended[info.key]}。静图与视频不支持精确接点。</p>}
            {group === 'ledge' && <p>这里可预演窗沿动作。真实桌面触发取决于平台能力、角色设置和实际支撑。</p>}
          </>}
          {result && <p>{result.status} · {result.detail}</p>}
          {report?.error && <p role="alert">{report.error}</p>}
        </section>
        {group === 'duo' && <label>同台伙伴<select aria-label="同台伙伴" value={peer?.key ?? ''}
          onChange={e => pick(e.target.value)}>
          {!peer && <option value="">请启用另一只精灵</option>}
          {options.map(t => <option key={t.key} value={t.key}>{t.label}</option>)}
        </select></label>}
        {active && !loading && <InteractionStage key={JSON.stringify([target.key, target.packId, target.pet?.revision,
          peer?.key, peer?.packId, peer?.pet?.revision, row.id, current])}
          target={target} row={row} peer={peer} results={checks} others={second?.results ?? empty} />}
        {api && target.pet && target.packId && match ?
          <InteractionMapping key={target.key + '/' + target.packId + '/' + row.id} api={api} profile={target.pet}
            media={match} row={row} revision={current} onSaved={update} onBusy={onBusy} onDirty={lock} /> :
          !loading && <p>选择已启用并穿戴角色包的精灵后，可逐项确认同名建议或手动绑定。已安装的原包仅供检查。</p>}
      </div>
    </div>
  </div>
}
