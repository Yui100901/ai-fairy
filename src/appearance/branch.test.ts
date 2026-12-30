import { it, expect } from 'vitest'
import fixture from '../../schemas/ai-fairy-actions-v1.story.json'
import legacy from '../../schemas/ai-fairy-actions-v1.sample.json'
import { validateActionLibrary, type Segment } from './actionProtocol'
import { branchTarget } from './actionProtocol'
import { addGroup, blankDocument, simulation } from '../studio/actions/builder'
import { presentation } from './sequence'

it('accepts the native contract fixtures, preserves old actions and validates the three editable patterns', () => {
  for (const sample of [fixture, legacy]) {
    const result = validateActionLibrary(sample)
    expect(result.ok && result.value).toEqual(sample)
  }
  const { library } = blankDocument('cookies')
  for (const pattern of ['choice', 'cookies', 'relay'] as const) {
    const group = addGroup(library, pattern)
    expect(validateActionLibrary(JSON.parse(JSON.stringify(library))).ok).toBe(true)
    for (const target of ['share', 'hide']) {
      const dry = simulation(library, false, { [group.id + '/start']: target })
      const act = dry.composites.find(c => c.id === group.id)!
      expect(act.segments.map(s => s.id)).toEqual(['start', target])
      expect(presentation(act).duration).toBe(7800)
      expect(act.segments[0]?.choice).toBeUndefined()
      expect(group.segments[0]!.choice?.options).toHaveLength(2)
    }
  }
})

it('rejects invalid choices, unregistered conditions, unsafe text and impossible time budgets at the segment', () => {
  const invalid: ((s: Segment) => void)[] = [
    s => { s.next = [] },
    s => { s.next = [{ id: 'share' }, { id: 'hidden' }] },
    s => { s.choice!.options[1]!.id = 'offer' },
    s => { s.choice!.options = [] },
    s => { s.choice!.slot = 2 },
    s => { s.choice!.atMs = 1001 },
    s => { s.choice!.options[0]!.target = 'start' },
    s => { s.choice!.options[0]!.target = 'nonexistent' },
    s => { s.choice!.question = 'https://invalid.test' },
    s => { s.choice!.options[0]!.label = '<script>' },
    s => { s.durationMs = 60001 },
    s => { s.next![0]!.when = 'v1:chance:101' },
    s => { s.next![0]!.when = 'v1:bond:0:1:6' },
    s => { Object.assign(s.choice!, { version: 2 }) },
  ]
  for (const change of invalid) {
    const raw = structuredClone(fixture)
    change(raw.composites[0]!.segments[0] as Segment)
    const checked = validateActionLibrary(raw)
    expect(!checked.ok && checked.diagnostics.some(d => d.path.includes('segments'))).toBe(true)
  }
})

it('resolves only one successor, preferring the answer, then ordered permitted conditions, then default', () => {
  const raw = fixture.composites.map(group => group.segments[0] as Segment)
  expect(branchTarget(raw[0]!, 0, 1, 'offer', true)).toBe('share')
  expect(branchTarget(raw[0]!, 0, 1, undefined, true)).toBe('hidden')
  expect(branchTarget(raw[1]!, 0, 1)).toBe('go')
  expect(branchTarget(raw[1]!, 0, 1, undefined, false, () => 3)).toBe('share')
  expect(branchTarget(raw[2]!, 0, 1)).toBe('receive')
  expect(branchTarget(raw[2]!, 0, 2)).toBe('keep')
})
