import { validateActionLibrary, type ActionId, type ActionLibrary, type AtomicAction,
  type CompositeAction } from '../appearance/actionProtocol'
import { readLibrary } from '../appearance/catalog'
import { resolveAction, type Plan } from '../appearance/pack'
import { exactStrip } from '../appearance/atomic'
import { modelLimit } from '../appearance/modelBudget'
import { stagePlan } from './stagePlan'
import { displayOrder, modelChoices, modelContact } from '../appearance/model3d'
import { petLabel, type Profile } from '../profiles/model'
import { legacyKeys, rehearsal, type Score } from './score'
import { project, type Material, type Projection } from './projection'

export const supportNames = { full: '完整', substitute: '可替代', unavailable: '暂不可用', review: '待复核' }
export type Support = keyof typeof supportNames
export interface Inspection { score?: Score; support: Support; details: string[] }

function check(value: ActionLibrary) {
  const result = validateActionLibrary(value)
  if (!result.ok) throw new Error(result.diagnostics[0]?.message ?? '动作库未通过校验')
  return result.value
}

// A source may import only explicitly listed IDs. Resolve the reachable
// dependency graph on demand, without merging private or unrelated entries.
async function expand(root: ActionLibrary, source: string, target: ActionId) {
  const cache = new Map<string, Promise<ActionLibrary>>([[source, Promise.resolve(check(root))]])
  const owners = new Map<ActionId, string>()
  const atoms = new Map<ActionId, AtomicAction>()
  const groups = new Map<ActionId, CompositeAction>()
  async function visit(id: ActionId, library: ActionLibrary, owner: string, path: string[]) {
    if (path.includes(owner + '/' + id) || path.length > 384) throw new Error('依赖出现循环或嵌套过深')
    const next = [...path, owner + '/' + id]
    const dep = library.dependencies?.find(d => d.actions.includes(id))
    if (dep) {
      if (!cache.has(dep.sourceId)) cache.set(dep.sourceId, readLibrary(dep.sourceId).then(check))
      const other = await cache.get(dep.sourceId)!
      if ((other.major ?? 1) !== dep.major || other.hidden?.includes(id)) throw new Error('依赖版本或发布范围已变化')
      return visit(id, other, dep.sourceId, next)
    }
    if (owners.has(id)) {
      if (owners.get(id) !== owner) throw new Error('存在同名的不同来源，请重新检查动作库')
      return
    }
    owners.set(id, owner)
    const atom = library.atoms.find(a => a.id === id)
    const group = library.composites.find(a => a.id === id)
    if (atom) atoms.set(id, atom)
    else if (group) {
      groups.set(id, group)
      for (const part of group.segments) {
        for (const step of part.steps) if (step.action) await visit(step.action, library, owner, next)
      }
    } else throw new Error('缺少动作 ' + id)
    const fallback = atom?.fallback ?? group?.fallback
    if (fallback) await visit(fallback, library, owner, next)
  }
  await visit(target, root, source, [])
  const library = check({ ...root, atoms: [...atoms.values()], composites: [...groups.values()],
    hidden: [], dependencies: [], rules: [] })
  return { atoms, groups, library, owners }
}

interface Actor {
  material: Material
  actions: Map<ActionId, string>
  plans: Map<ActionId, Plan>
  models: Map<ActionId, string>
  pending?: string
}
async function resolveActor(pet: Profile, expanded: Awaited<ReturnType<typeof expand>>, resolve: typeof resolveAction): Promise<Actor> {
  const actor: Actor = { material: { variants: {}, contacts: [] }, actions: new Map(), plans: new Map(), models: new Map() }
  const { material, plans, actions } = actor
  for (const [id] of expanded.atoms) {
    if (!pet.packId) {
      const legacy = legacyKeys.get(id)
      if (legacy && id.startsWith('core:')) {
        material.variants[id] = 1
        actions.set(id, legacy)
      }
      continue
    }
    try {
      const sourceId = expanded.owners.get(id)
      const plan = await resolve(pet.packId, id, { petId: pet.id, sourceId })
      const settings = pet.modelSettings?.packId === pet.packId ? pet.modelSettings : undefined
      if (settings?.mode !== '2d' && displayOrder(plan, pet.packId, settings)[0] === '3d') {
        const { model, modelBinding } = plan
        if (!model || !modelBinding?.revision || modelBinding.packId !== pet.packId) {
          actor.pending = '模型修订无法确认，请重新预检'
          continue
        }
        const choices = modelChoices(model, modelBinding, settings)
        if (choices?.action !== id) continue
        const { clips } = choices
        actions.set(id, id)
        plans.set(id, plan)
        material.variants[id] = clips.length
        actor.models.set(id, model.type.toUpperCase() + ' ' + clips.map(c => '#' + c.index).join('、'))
        for (const marker of expanded.atoms.get(id)!.markers) {
          if (clips.some(clip => modelContact({ action: id, clip, revision: modelBinding.revision }, id, marker.id))) {
            material.contacts.push([id, marker.id])
          }
        }
        continue
      }
      // Never silently turn a missing custom action into idle. The compiler
      // will select an explicitly declared fallback, including any markers.
      if (!plan.candidates.length || plan.resolvedAction !== id) continue
      material.variants[id] = plan.candidates.length
      actions.set(id, id)
      plans.set(id, plan)
      for (const marker of expanded.atoms.get(id)!.markers) {
        if (plan.candidates.some(c => exactStrip(plan, c, marker.id))) {
          material.contacts.push([id, marker.id])
        }
      }
    } catch { actor.pending = '素材暂时无法读取，请检查形象和已发布版本' }
  }
  return actor
}

function build(result: Projection, expanded: Awaited<ReturnType<typeof expand>>, actors: Actor[],
  cast: Profile[], target: ActionId, sourceId: string, requested: ActionId): Inspection {
  const { library, atoms, groups, owners } = expanded
  const { order, segments } = result
  const title = atoms.get(target)?.name ?? groups.get(target)!.name
  const roles = order.map(index => actors[index]!)
  const details: string[] = []
  if (target !== requested) details.push('整段替代为「' + title + '」 · ' + target)
  if (order.some((i, slot) => i !== slot)) details.push('已按角色能力换位，优先匹配原动作与接点')
  const score = rehearsal({ id: target, name: title, segments, slots: order.length, entries: ['demo'], tags: [] },
    roles.map(r => r.actions))
  score.order = order
  score.sourceId = sourceId
  score.sources = owners
  score.plans = roles.map(r => r.plans)
  score.atoms = atoms
  score.seekable = true
  let contexts = 0
  for (const [slot, actor] of roles.entries()) {
    const pet = cast[order[slot]!]!
    const used = new Set(score.steps.filter(s => s.kind === 'body' && s.slot === slot).map(s => s.action!))
    if ([...used].some(id => actor.models.has(id))) contexts++
    const assets = [...used].map(id => {
      const plan = actor.plans.get(id)
      const name = atoms.get(id)?.name ?? id
      if (!plan) return name + '（内置）'
      const model = actor.models.get(id)
      if (model) return name + '（' + model + '）'
      if (plan.candidates.some(c => c.kind === 'video')) score.seekable = false
      return name + '（' + plan.candidates.map(c => ({ still: '静帧', strip: '序列帧', video: '视频' })[c.kind] + ' #' + c.assetId).join('、') + '）'
    })
    details.push('角色 ' + (slot + 1) + ' · ' + petLabel(pet, cast) + ' · ' + (assets.join('、') || '对白与道具'))
  }
  if (contexts > modelLimit) throw Error('三维画布最多两块，请把一只精灵换成二维形象。')
  if (score.steps.some(s => s.kind === 'body' && (s.marker || s.action && atoms.get(s.action)?.markers.length))) {
    // Resolve against the director's order, never the original checkbox order.
    // This reads metadata only. Actual projection is checked on stage startup.
    stagePlan(score, order.map(index => cast[index]!))
    score.seekable = true
  }
  if (result.substitute) {
    const original = library.composites.find(c => c.id === target)
    for (const part of segments) {
      const before = original?.segments.find(s => s.id === part.id)
      for (const step of part.steps) {
        const id = before?.steps.find(s => s.id === step.id)?.action ?? (!original ? target : undefined)
        if (id && step.action && step.action !== id) details.push(id + ' → ' + step.action)
      }
      if (before && before.steps.length > part.steps.length) details.push('已跳过不支持的可选轨道')
    }
  }
  return { score, support: result.substitute || target !== requested ? 'substitute' : 'full', details }
}

// This entry also serves the workbench's draft preview. The published demo
// checks entry visibility and catalog revision separately before each launch.
export async function inspectDemo(library: ActionLibrary, id: ActionId, cast: Profile[], sourceId: string,
  resolve = resolveAction): Promise<Inspection> {
  if (!cast.length || cast.length > 3 || new Set(cast.map(p => p.id)).size !== cast.length)
    return { support: 'unavailable', details: ['请勾选一至三只不同的精灵'] }
  try {
    const expanded = await expand(library, sourceId, id)
    const actors = await Promise.all(cast.map(p => resolveActor(p, expanded, resolve)))
    const pending = actors.find(a => a.pending)?.pending
    let current: ActionId | undefined = id
    const visited = new Set<string>()
    let reason = '当前角色缺少所需动作、接点或能力'
    while (current && !visited.has(current)) {
      visited.add(current)
      try {
        const result = await project(expanded.library, current, actors.map(a => a.material))
        if (pending && result.substitute) return { support: 'review', details: [pending] }
        return build(result, expanded, actors, cast, current, sourceId, id)
      } catch (error) {
        reason = error instanceof Error ? error.message : String(error)
        if (pending) return { support: 'review', details: [pending] }
        current = expanded.groups.get(current)?.fallback
      }
    }
    return { support: 'unavailable', details: [reason] }
  } catch (error) {
    return { support: 'review', details: [error instanceof Error ? error.message : '请重新检查动作库与依赖版本'] }
  }
}
