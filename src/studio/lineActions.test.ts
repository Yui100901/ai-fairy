import { expect, it, vi } from 'vitest'
import { queryCatalog, type CatalogItem } from '../appearance/catalog'
import { defaults } from '../profiles/model'
import { lineAtom, resolveLineAction } from './lineActions'

vi.mock('../appearance/catalog', () => ({ queryCatalog: vi.fn() }))

const action: CatalogItem = {
  sourceId: 'builtin', sourceKind: 'builtin', version: 1, name: '开心',
  actionId: 'core:happy', kind: 'atom', tags: [], entries: ['rule'], slots: 1, broadcast: true,
  atom: { id: 'core:happy', name: '开心', durationMs: 1000, markers: [], entries: ['rule'], tags: [] },
}

it('only accepts a single, direct, published body atom, without another dialogue or a desktop capability', () => {
  expect(lineAtom(action)).toBe(true)
  expect(lineAtom({ ...action, kind: 'composite' })).toBe(false)
  expect(lineAtom({ ...action, entries: ['demo'] })).toBe(false)
  expect(lineAtom({ ...action, reason: '已停用' })).toBe(false)
  expect(lineAtom({ ...action, slots: 2 })).toBe(false)
  for (const c of ['dialogue', 'host', 'motion', 'sound'] as const) {
    expect(lineAtom({ ...action, atom: { ...action.atom!, capabilities: [c] } })).toBe(false)
  }
})

it('scopes the lookup to the exact ID and disallows an implicit fallback or a namesake', async () => {
  const pet = defaults().pets[0]!
  vi.mocked(queryCatalog).mockResolvedValue({ revision: 2, items: [action] })
  expect(await resolveLineAction(pet, 'builtin/core:happy')).toMatchObject({ actionId: action.actionId, substitute: false })
  expect(queryCatalog).toHaveBeenCalledWith({ entry: 'rule', slots: 1, sourceId: 'builtin', actionId: action.actionId })
  expect(await resolveLineAction(pet, 'other/core:happy')).toBeUndefined()
  expect(await resolveLineAction(pet, 'builtin/core:idle')).toBeUndefined()
})
