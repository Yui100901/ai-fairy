import { exits } from './Branches'
import { startStory } from '../../play/story'
import { reference } from '../../runtime/single'
import { useEffect, useRef, useState } from 'react'
import { validateActionLibrary, type ActionId, type ActionLibrary } from '../../appearance/actionProtocol'
import { resolveAction } from '../../appearance/pack'
import { displayOrder } from '../../appearance/model3d'
import { inspectDemo, supportNames, type Inspection } from '../../play/inspectDemo'
import { ScorePreview } from '../../play/ScorePreview'
import { petLabel, type Profile } from '../../profiles/model'
import type { ActionDocument, AuthorApi } from './api'
import { simulation, type Definition } from './builder'

function localAtoms(library: ActionLibrary, target: ActionId) {
  const ids = new Set<ActionId>()
  const pending = [target]
  while (pending.length) {
    const id = pending.pop()!
    if (ids.has(id)) continue
    ids.add(id)
    const atom = library.atoms.find(a => a.id === id)
    const group = library.composites.find(c => c.id === id)
    const fallback = atom?.fallback ?? group?.fallback
    if (fallback) pending.push(fallback)
    if (group) for (const part of group.segments) {
      for (const step of part.steps) if (step.action) pending.push(step.action)
    }
  }
  return library.atoms.filter(a => ids.has(a.id))
}

export async function inspectDocument(document: ActionDocument, target: ActionId, source: string,
  cast: Profile[], near: boolean, drafts?: Pick<AuthorApi, 'rehearse'>, force?: Record<string, string>): Promise<Inspection> {
  const result = validateActionLibrary(document.library)
  if (!result.ok) {
    const problem = result.diagnostics[0]!
    throw new Error(problem.path + ' · ' + problem.message)
  }
  const simulated = simulation(document.library, near, force)
  const inspectReceipts = (result: Inspection) => {
    // The document can be shared across appearances. Report missing
    // per-pack hits here and preserve the portable button/keyboard path.
    const actor = cast[0]
    const route = simulated.composites.find(g => g.id === target)?.segments
    if (!actor || !result.score || !route) return result
    for (const part of document.library.composites.find(g => g.id === target)?.segments ?? []) {
      const r = part.choice?.receive
      if (!r || !route.some(s => s.id === part.id)) continue
      const plan = result.score.plans?.[0]?.get(r.action)
      const hit = actor.packId && plan && !plan.reason && plan.resolvedAction === r.action &&
        displayOrder(plan, actor.packId, actor.modelSettings ?? undefined)[0] === '2d' &&
        plan.hotspots?.some(h => h.id === r.hotspot && h.action === r.action && h.accepts.includes('prop'))
      result.details.push(part.id + ' · ' + r.hotspot + (hit
        ? ' → ' + r.option + ' · ' + r.atMs + '–' + (r.atMs + r.durationMs) + ' 毫秒，实际按绘制帧判定'
        : ' · 当前形象缺少可签收的原姿势热区，仍可用按钮或键盘'))
    }
    return result
  }
  if (!drafts) return inspectReceipts(await inspectDemo(simulated, target, cast, source))
  const packs = [...new Set(cast.map(p => p.packId).filter((id): id is string => !!id))]
  const atoms = localAtoms(simulated, target)
  const requests = packs.flatMap(appearanceId => atoms.map(atom => ({ appearanceId, actionId: atom.id })))
  const preview = await drafts.rehearse(document, requests)
  const plans = new Map(requests.map((q, i) => [q.appearanceId + '/' + q.actionId, preview.plans[i]]))
  const checked = await inspectDemo(simulated, target, cast, source, async (packId, id, origin) => {
    if (origin?.sourceId !== source) return resolveAction(packId, id, origin)
    const plan = plans.get(packId + '/' + id)
    if (!plan) throw new Error('请重新检查草稿映射')
    return plan
  })
  return inspectReceipts({ ...checked, details: [...checked.details, ...preview.warnings] })
}

interface Props {
  document: ActionDocument
  source: string
  action: Definition
  pets: Profile[]
  drafts?: AuthorApi
  published?: boolean
}

export function Rehearsal({ document, source, action, pets, drafts, published }: Props) {
  const [force, setForce] = useState<Record<string, string>>({})
  const active = pets.filter(p => p.enabled)
  const target = 'event' in action ? action.action : action.id
  const group = document.library.composites.find(c => c.id === target)
  const slots = group?.slots ?? 1
  const [selection, select] = useState(() => active.slice(0, slots).map(p => p.id))
  const [near, setNear] = useState(false)
  const [preview, setPreview] = useState<Inspection>()
  const [playing, play] = useState(false)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const request = useRef(0)
  const cast = selection.flatMap(id => active.filter(p => p.id === id))
  const signature = JSON.stringify(cast.map(p => [p.id, p.revision, p.generation, p.packId]))
  const branch = document.library.composites.find(c => c.id === target)?.segments
    .some(s => s.next?.some(e => e.when === 'near'))
  useEffect(() => {
    setPreview(undefined)
    setError('')
    play(false)
    setPending(false)
    return () => { request.current++ }
  }, [signature, near, document, target, force])
  async function inspect() {
    const id = ++request.current
    setPending(true)
    setPreview(undefined)
    setError('')
    try {
      const result = await inspectDocument(document, target, source, cast, near, drafts, force)
      if (id === request.current) {
        setPreview(result)
        if (result.score && result.support === 'full') play(true)
      }
    } catch (error) {
      if (id === request.current) setError(error instanceof Error ? error.message : String(error))
    } finally {
      if (id === request.current) setPending(false)
    }
  }
  const score = preview?.score
  const ordered = score?.order?.flatMap(i => cast[i] ? [cast[i]!] : []) ?? cast
  return <section className="as-card as-rehearsal" aria-label="静音试演">
    <strong>静音试演 · {slots} 个角色槽</strong>
    <p>按勾选顺序出场，仅在预演舞台播放。试演不影响桌面、正式目录或行为记录。</p>
    <div className="fs-row">
      {active.map(pet => {
        const pos = cast.findIndex(p => p.id === pet.id)
        return <label className="fs-check" key={pet.id}><input type="checkbox" checked={pos >= 0}
          disabled={pos < 0 && cast.length >= 3}
          onChange={event => select(event.target.checked ? [...cast.map(p => p.id), pet.id] : selection.filter(id => id !== pet.id))} />
          {pos >= 0 && (pos + 1) + ' · '}{petLabel(pet, active)}</label>
      })}
      {!active.length && <p>启用精灵后即可选择出场角色。</p>}
    </div>
    {group?.segments.map(part => {
      const routes = exits(part)
      const key = target + '/' + part.id
      return routes.length > 1 && <label key={key}>试走 {part.id}
        <select value={force[key] ?? ''} onChange={event => setForce({ ...force, [key]: event.target.value })}>
          <option value="">使用模拟条件或默认</option>
          {routes.map((route, i) => <option key={i} value={route.target}>{route.label} → {route.target}</option>)}
        </select>
      </label>
    })}
    {published && group?.entries.includes('demo') && <button type="button" disabled={pending || cast.length !== slots}
      onClick={async () => {
        const id = ++request.current
        setPending(true)
        const started = await startStory(reference({ sourceId: source, actionId: target }), cast.map(p => p.id))
        if (id === request.current) {
          setPending(false)
          setError(started ? '' : '无法开演。请先召唤所有角色，检查勿扰、忙碌、素材和出场顺序。')
        }
      }}>桌面演出已发布剧情</button>}
    {branch && <label className="fs-check"><input type="checkbox" checked={near}
      onChange={event => setNear(event.target.checked)} />模拟指针靠近</label>}
    <div className="fs-row">
      <button type="button" onClick={() => void inspect()} disabled={pending || !cast.length}>
        {pending ? '正在检查…' : drafts ? '试演草稿' : '试演所选动作'}</button>
      {preview && <strong>{supportNames[preview.support]}</strong>}
      {score && <button className="fs-primary" type="button" onClick={() => play(true)}>
        {preview?.support === 'substitute' ? '使用替代试演' : '再次试演'}</button>}
    </div>
    {error && <p role="alert">{error}</p>}
    {preview && <ul>{preview.details.map((detail, i) => <li key={i}>{detail}</li>)}</ul>}
    {playing && score && ordered.length === cast.length && <ScorePreview score={score} cast={ordered}
      draftSource={drafts ? source : undefined}
      still={!!globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches} close={() => play(false)} />}
  </section>
}
