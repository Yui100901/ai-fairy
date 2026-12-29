import type { CatalogSnapshot } from '../appearance/catalog'
import type { Profile } from '../profiles/model'
import type { RuleCandidate } from '../runtime/opportunity'
import type { RuntimeRules } from '../runtime/rules'
import { permitted, prepareSingle, reference, type ActionRef } from '../runtime/single'
import { lineAtom } from '../studio/lineActions'

export type SoloCatalog = CatalogSnapshot & { candidates: RuleCandidate[] }

// No house lookup or refresh. Each floating surface resolves against the
// catalog validated by this release's native host.
export function bindActions(pet: Profile, catalog?: SoloCatalog | null) {
  const items = new Map(catalog?.items.map(item => [reference(item), item] as const))
  const rules: RuntimeRules | undefined = catalog ? {
    revision: catalog.revision,
    candidates: catalog.candidates.filter(rule => rule.enabled && rule.petId === pet.id &&
      rule.appearanceId === (pet.packId ?? pet.appearance)),
    async resolve(rule) {
      const item = items.get(reference(rule))
      return item && prepareSingle(item, pet, 'rule', rule.allowFallback)
    },
  } : undefined
  async function shortcut(key: string, revision: number) {
    const item = items.get(key as ActionRef)
    if (revision !== pet.revision || !pet.shortcuts?.includes(key) || !item || !permitted(item, 'shortcut')) {
      throw new Error('此作品没有该快捷动作')
    }
    return item
  }
  async function lineAction(owner: Profile, key: ActionRef) {
    const item = items.get(key)
    if (owner.id === pet.id && item && lineAtom(item)) return prepareSingle(item, pet, 'rule')
  }
  return { rules, shortcut, lineAction }
}
