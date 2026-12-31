import { expect, it, vi } from 'vitest'
import { LEGACY_ACTION_ALIASES, validateActionLibrary } from './actionProtocol'
import { interactionAtoms } from './interactions'
import { onCatalogChanged, queryCatalog, readLibrary } from './catalog'

it('lists legacy aliases plus registered interaction IDs with detached browser snapshots', async () => {
  const { items, revision } = await queryCatalog()
  const atoms = items.filter(item => item.kind === 'atom')
  expect(atoms.map(item => item.actionId).sort()).toEqual([
    ...Object.values(LEGACY_ACTION_ALIASES), ...interactionAtoms.map(atom => atom.id),
  ].sort())
  expect(Object.values(LEGACY_ACTION_ALIASES)).toHaveLength(41)
  expect(atoms.every(item => item.sourceKind === 'builtin' && item.slots === 1)).toBe(true)
  const demo = await queryCatalog({ entry: 'demo', slots: 1 })
  expect(demo.items).toEqual(atoms)
  expect(demo.revision).toBe(revision)
  const core = await queryCatalog({ entry: 'shortcut', tag: '基础' })
  expect(core.items).toHaveLength(15)
  expect(core.items.every(item => item.broadcast)).toBe(true)
  const social = await queryCatalog({ entry: 'demo', slots: 2, tag: '相遇' })
  expect(social.items).toHaveLength(15)
  expect(social.items.every(i => i.composite?.id.startsWith('social:') && i.entries.length === 1)).toBe(true)
  expect((await queryCatalog({ slots: 2, entry: 'shortcut' })).items).toHaveLength(0)
  expect((await queryCatalog({ slots: 2, entry: 'rule' })).items).toHaveLength(0)
  expect((await queryCatalog({ event: 'pet.arrive' })).items).toHaveLength(0)
  expect((await queryCatalog({ sourceId: 'local' })).items).toHaveLength(0)
  const read = await readLibrary('builtin')
  read.atoms.length = 0
  items[0]!.atom!.name = '更改名称'
  expect((await readLibrary('builtin')).atoms[0]!.name).toBe('待机')
  await expect(readLibrary('private')).rejects.toThrow(/网页预览/)
  const listener = vi.fn()
  const stop = await onCatalogChanged(listener)
  stop()
  expect(listener).not.toHaveBeenCalled()
})

it('accepts only declared dependencies, unambiguous IDs and known hidden actions', () => {
  const library = {
    format: 'ai-fairy-actions', version: 1, id: 'snacks', revision: 2, major: 1,
    dependencies: [{ sourceId: 'builtin', major: 1, actions: ['core:playing'] }],
    hidden: ['tea:bite'],
    atoms: [{ id: 'tea:bite', name: '点心', durationMs: 1200, markers: [], entries: ['demo'], tags: [], fallback: 'core:playing' }],
    composites: [], rules: [],
  }
  expect(validateActionLibrary(library).ok).toBe(true)
  for (const change of [
    { major: 0 }, { dependencies: [] }, { hidden: ['tea:lost'] },
    { dependencies: [...library.dependencies, ...library.dependencies] },
    { dependencies: [{ sourceId: 'snacks', major: 1, actions: ['core:playing'] }] },
    { dependencies: [{ sourceId: 'other', major: 1, actions: ['core:playing', 'tea:bite'] }] },
  ]) expect(validateActionLibrary({ ...library, ...change }).ok).toBe(false)
})
