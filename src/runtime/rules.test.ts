import { expect, it, vi } from 'vitest'
import { queryCatalog, type CatalogItem } from '../appearance/catalog'
import { defaults } from '../profiles/model'
import { type RuleCandidate } from './opportunity'
import { prepareExpression } from '../runtime/expression'
import type { Plan } from '../psychology/bridge'
import type { SingleSequence } from './single'

vi.mock('../appearance/catalog', () => ({ listRules: vi.fn(), queryCatalog: vi.fn() }))

const pet = defaults().pets[0]!
const rule: RuleCandidate = {
  petId: pet.id, appearanceId: pet.appearance, sourceId: 'tea', actionId: 'tea:pause',
  ruleId: 'tea:break', event: 'pet.head', priority: 8, weight: 1, cooldownMs: 200,
  allowFallback: false, order: 1, afterMs: 0, enabled: true,
}
const plan: SingleSequence = {
  sourceId: 'tea', actionId: 'tea:pause', substitute: false, duration: 1000,
  beats: [{ at: 0, action: 'core:happy' }],
}
const ticket:Plan={kind:'pet.head',revision:1,version:1,catalogRevision:3,reason:'selected',
  chosen:{variant:rule,target:rule,intentId:'tea'}}

it('loads only the frozen target and rejects disabled, foreign and stale entries', async () => {
  const item: CatalogItem = {
    sourceId: 'tea', sourceKind: 'library', version: 2, actionId: 'tea:pause', name: '喝茶',
    entries: ['rule'], tags: [], kind: 'composite', slots: 1, broadcast: false,
    composite: { id: 'tea:pause', name: '喝茶', entries: ['rule'], slots: 1, tags: [], segments: [{
      id: 'cup', startMs: 0, durationMs: 1000, steps: [
        { id: 'a', atMs: 0, durationMs: 1000, kind: 'body', slot: 0, action: 'core:happy' },
      ],
    }] },
  }
  vi.mocked(queryCatalog).mockResolvedValue({revision:3,items:[item]})
  expect(await prepareExpression(pet,ticket,()=>true)).toMatchObject(plan)
  expect(queryCatalog).toHaveBeenCalledExactlyOnceWith({sourceId:'tea',actionId:'tea:pause',slots:1,entry:'rule'})
  const foreign={...item,sourceId:'other'}
  expect(await prepareExpression(pet,ticket,()=>true,{revision:3,items:[foreign]})).toBeUndefined()
  expect(await prepareExpression(pet,ticket,()=>true,{revision:3,items:[{...item,reason:'disabled'}]})).toBeUndefined()
  expect(await prepareExpression(pet,ticket,()=>false,{revision:3,items:[item]})).toBeUndefined()
})
