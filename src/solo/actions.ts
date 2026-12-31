import type { CatalogSnapshot } from '../appearance/catalog'
import type { Profile } from '../profiles/model'
import type { RuleCandidate } from '../runtime/opportunity'
import type { ActionId } from '../appearance/actionProtocol'
import { permitted, prepareSingle, reference, type ActionRef } from '../runtime/single'
import { lineAtom } from '../studio/lineActions'

type Target = { sourceId: string; actionId: ActionId }
export interface SoloSelection {
  variant: Target & { allowFallback: boolean }
  target: Target
}
export type SoloCatalog = CatalogSnapshot & { candidates: RuleCandidate[] }

// No house lookup or refresh. Each floating surface resolves against the
// catalog validated by this release's native host.
export function bindActions(pet: Profile, catalog?: SoloCatalog | null) {
  const items = new Map(catalog?.items.map(item => [reference(item), item] as const))
  async function resolveRule({ variant, target }: SoloSelection, revision: number) {
    if (catalog?.revision !== revision || variant.sourceId !== target.sourceId) return
    const item = items.get(reference(variant))
    if (!item || !permitted(item, 'rule')) return
    const selected = await prepareSingle(item, pet, 'rule', variant.allowFallback)
    return reference(selected) === reference(target) ? selected : undefined
  }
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
  return { resolveRule, shortcut, lineAction }
}
