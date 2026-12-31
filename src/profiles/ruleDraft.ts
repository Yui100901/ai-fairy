import type { CatalogItem, RuleOverride } from '../appearance/catalog'
import { listRules, queryCatalog } from '../appearance/catalog'
import { permitted, reference } from '../runtime/single'
import { lookKey, newId, scenes, type Scene } from '../studio/model'
import type { Profile } from './model'

export const events = Object.entries(scenes).map(([scene, label]) => ({ event: 'pet.' + scene, label }))
export const eventLabel = (event: string) => scenes[event.slice(4) as Scene] ?? event

export const numbers = [
  ['priority', '优先级', -1000, 1000],
  ['weight', '权重', 1, 1000],
  ['cooldownMs', '冷却（毫秒）', 0, 86_400_000],
  ['afterMs', '等待（毫秒）', 0, 86_400_000],
  ['order', '同层顺序', 0, 65535],
] as const

export function checkRule(draft: RuleOverride) {
  for (const [key, label, min, max] of numbers) {
    if (!Number.isInteger(draft[key]) || draft[key] < min || draft[key] > max) {
      return label + '须为 ' + min + ' 到 ' + max + ' 的整数'
    }
  }
  if (draft.event !== 'pet.idle' && draft.afterMs) return '只有空闲事件支持等待时间，请设为 0'
}

export interface RuleView {
  revision: number
  profileRevision: number
  appearanceId: string
  items: Map<string, CatalogItem>
  templates: CatalogItem[]
  rules: RuleOverride[]
}

export async function getRuleView(pet: Profile): Promise<RuleView> {
  // Read revision first. A subsequent change will always fail a stale patch.
  const { items, revision } = await queryCatalog({ entry: 'rule', slots: 1 })
  const rules = await listRules(pet.id)
  const usable = new Map<string, CatalogItem>()
  for (const item of items) if (permitted(item, 'rule')) usable.set(reference(item), item)
  const templates = items.filter(i => !i.reason && i.rule && usable.has(i.sourceId + '/' + i.rule.action))
  return { items: usable, revision, profileRevision: pet.revision, appearanceId: lookKey(pet), templates,
    rules: rules.filter(rule => rule.petId === pet.id && rule.appearanceId === lookKey(pet)) }
}

export function newRule(pet: Profile, view: RuleView, template?: CatalogItem): RuleOverride {
  const base = template?.rule
  const action = template && base ? view.items.get(template.sourceId + '/' + base.action) :
    [...view.items.values()].find(i => i.actionId === 'picnic:tea') ?? view.items.values().next().value
  if (!action) throw new Error('没有可用的单宠动作')
  const event = base?.event === 'pet.arrive' ? 'pet.summon' : base?.event ?? 'pet.idle'
  return {
    petId: pet.id, appearanceId: lookKey(pet), ruleId: ('local:r' + newId().replaceAll('-', '').slice(0, 24)) as RuleOverride['ruleId'],
    actionId: action.actionId, sourceId: action.sourceId, event,
    priority: base?.priority ?? 10, weight: base?.weight ?? 1, order: view.rules.length,
    cooldownMs: base?.cooldownMs ?? (event === 'pet.idle' ? 90_000 : 0),
    afterMs: event === 'pet.idle' ? base?.afterMs ?? 90_000 : 0,
    enabled: true, allowFallback: false, condition: base?.condition ?? 'always',
  }
}
