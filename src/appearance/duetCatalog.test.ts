import { readFileSync } from 'node:fs'
import { expect, it, vi } from 'vitest'
import builtin from './builtinActions.json' with { type: 'json' }
import { actionNames } from './actions'
import { exactDuet, isDuet } from './duetCatalog'
import catalog from './duetActions.json'

const invoke = vi.hoisted(() => vi.fn())
vi.mock('@tauri-apps/api/core', () => ({ invoke }))

it('keeps aliases unambiguous and both author schemas in sync with the native slot table', () => {
  const standard = Object.keys(actionNames)
  const aliases = Object.values(catalog).flat()
  expect(Object.entries(catalog).map(([id, names]) => [id.replace('-', ':'), names[0]]))
    .toEqual(builtin.atoms.filter(a => a.id.startsWith('duet:')).map(a => [a.id, a.name]))
  expect(new Set(aliases).size).toBe(aliases.length)
  expect(isDuet('duet-snack')).toBe(true)
  expect(isDuet('duet-anything')).toBe(false)
  expect(isDuet('constructor')).toBe(false)
  for (const name of ['appearance', 'fairy']) {
    const schema = JSON.parse(readFileSync('docs/' + name + '.schema.json', 'utf8'))
    expect(schema.properties.actions.propertyNames.enum.sort()).toEqual([...standard, ...Object.keys(catalog)].sort())
    if (name === 'appearance') expect(schema.properties.model.properties.clips.propertyNames.enum.sort()).toEqual([...standard].sort())
  }
})

it('never treats idle fallback, a model or a missing asset as an exact 2D action', async () => {
  const id = 'duet-startle'
  const plan = { resolvedAction: id, candidates: [{ assetId: 5 }] }
  invoke.mockResolvedValueOnce({ ...plan, resolvedAction: 'idle' })
    .mockResolvedValueOnce({ ...plan, candidates: [] })
    .mockResolvedValueOnce({ ...plan, model: {} })
    .mockRejectedValueOnce(Error())
    .mockResolvedValueOnce(plan)
  expect(await exactDuet('a', id)).toBeUndefined()
  expect(await exactDuet('a', id)).toBeUndefined()
  expect(await exactDuet('a', id, { packId: 'a', mode: '3d' })).toBeUndefined()
  expect(await exactDuet('a', id)).toBeUndefined()
  expect(await exactDuet('a', id)).toEqual(plan)
})
