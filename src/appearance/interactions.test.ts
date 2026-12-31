import { describe, expect, it } from 'vitest'
import { validateActionLibrary } from './actionProtocol'
import { builtinSnapshot } from './catalog'
import { builtinLibrary } from './builtinLibrary'
import { interactionAtoms, interactionFor, interactionId, interactions } from './interactions'

describe('host interaction catalog', () => {
  it('keeps 30 phases and their explicit directions reachable without adding legacy slots', () => {
    expect(interactions).toHaveLength(30)
    expect(new Set(interactions.map(row => row.key)).size).toBe(30)
    expect(interactionAtoms).toHaveLength(42)
    expect(builtinSnapshot({ tag: '互动', entry: 'demo' }).items.map(a => a.actionId))
      .toEqual(interactionAtoms.map(a => a.id))
    expect(interactionFor('custom:edge-hide')).toBeUndefined()
    expect(interactionFor('falling-left')).toBeUndefined()
    expect(() => interactionId('constructor')).toThrow()
  })

  it.each(interactions)('provides authoring guidance, direction and reachable fallback for $id', row => {
    for (const field of [row.enter, row.exit, row.anchor, row.guide]) expect(field.trim()).not.toBe('')
    expect(row.frames).toBeGreaterThan(0)
    expect(row.fps).toBeGreaterThan(0)
    expect(row.fps).toBeLessThanOrEqual(60)
    const find = (id: string) => builtinLibrary.atoms.find(a => a.id === id)
    expect(find(row.id)?.fallback).toBe(row.fallback)
    expect(find(row.fallback)).toBeDefined()
    for (const side of ['left', 'right'] as const) {
      const key = interactionId(row.key, side)
      expect(key).toBe(row.directional ? row.id + '-' + side : row.id)
      expect(interactionFor(key)).toBe(row)
      expect(find(key)?.fallback).toBe(row.directional ? row.id : row.fallback)
    }
  })

  it('rejects cyclic fallback even if each referenced action exists', () => {
    const library = structuredClone(builtinLibrary)
    library.atoms.find(a => a.id === 'interaction:edge-peek')!.fallback = 'interaction:edge-peek-left'
    expect(validateActionLibrary(library).ok).toBe(false)
  })
})

it('rehearses held, soothed and waking sequences with real catalog references', async () => {
  const { sequence } = await import('../studio/actions/interactionReview')
  for (const [group, last] of [['hold', 'interaction:land-soft'], ['mood', 'interaction:soothed'], ['nap', 'core:idle']] as const) {
    const steps = sequence(group, 'left', false)
    expect(steps.at(-1)?.id).toBe(last)
    for (const step of steps) expect(builtinLibrary.atoms.some(a => a.id === step.id)).toBe(true)
  }
})
