import { useEffect, useState } from 'react'
import { onCatalogChanged, queryCatalog, type CatalogItem } from '../appearance/catalog'
import type { ActionId } from '../appearance/actionProtocol'
import type { Profile } from '../profiles/model'
import { permitted, prepareSingle, reference, type ActionRef } from '../runtime/single'

// A sentence cannot start another dialogue, a script or a desktop action.
export function lineAtom(item: CatalogItem) {
  return item.kind === 'atom' && permitted(item, 'rule') && !item.atom?.capabilities?.some(c => c !== 'body')
}

export async function resolveLineAction(pet: Profile, key: ActionRef) {
  const [sourceId, action] = key.split('/')
  const result = await queryCatalog({ sourceId, actionId: action as ActionId, entry: 'rule', slots: 1 })
  const item = result.items.find(i => lineAtom(i) && reference(i) === key)
  return item && prepareSingle(item, pet, 'rule')
}

export function useLineAtoms(active: boolean) {
  const [items, set] = useState<Map<string, CatalogItem>>()
  useEffect(() => {
    if (!active) return
    let live = true, serial = 0
    let dispose: (() => void) | undefined
    async function load() {
      const token = ++serial
      try {
        const view = await queryCatalog({ entry: 'rule', slots: 1 })
        if (!live || token !== serial) return
        set(new Map(view.items.filter(lineAtom).map(item => [reference(item), item])))
      } catch {
        if (live && token === serial) set(new Map())
      }
    }
    void load()
    void onCatalogChanged(load).then(off => { if (live) dispose = off; else off() }).catch(() => {})
    return () => { live = false; dispose?.() }
  }, [active])
  return active ? items : undefined
}
