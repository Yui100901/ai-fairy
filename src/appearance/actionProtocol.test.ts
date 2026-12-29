import { describe, expect, it } from 'vitest'
import { LIMITS, normalizeLegacyActionId, validateActionLibrary, type ActionLibrary } from './actionProtocol'

const valid: ActionLibrary = {
  format: 'ai-fairy-actions', version: 1, id: 'demo', revision: 1,
  atoms: [
    { id: 'picnic:bite', name: '咬一口', tags: ['原子', '单宠'], entries: ['demo', 'shortcut', 'rule'],
      broadcast: true, durationMs: 1200, markers: [{ id: 'handoff', atMs: 900 }], fallback: 'core:playing' },
    { id: 'core:playing', name: '玩耍', tags: ['内置'], entries: ['demo'], durationMs: 800, markers: [] },
  ],
  composites: [{
    id: 'picnic:snack', name: '午后小点心', tags: ['组合', '单宠'], entries: ['demo'],
    slots: 1, segments: [{
      id: 'snack', startMs: 0, durationMs: 2600,
      steps: [
        { id: 'bite', atMs: 0, durationMs: 1200, kind: 'body', action: 'picnic:bite', slot: 0 },
        { id: 'cookie', atMs: 200, durationMs: 800, kind: 'prop', slot: 0 },
        { id: 'wave', atMs: 1400, durationMs: 900, kind: 'body', action: 'core:playing', slot: 0 },
        { id: 'line', atMs: 1400, durationMs: 1200, kind: 'dialogue', slot: 0 },
      ],
    }],
  }],
  rules: [{ id: 'picnic:on-arrive', name: '到达时点心', entries: ['rule'], event: 'pet.arrive', action: 'picnic:snack', priority: 10 }],
}

describe('action protocol v1', () => {
  it('normalizes legacy display keys without using names as protocol IDs', () => {
    expect(normalizeLegacyActionId('idle')).toBe('core:idle')
    expect(normalizeLegacyActionId('duet-give')).toBe('duet:give')
    expect(normalizeLegacyActionId('picnic:bite')).toBe('picnic:bite')
    for (const unknown of ['未注册', '__proto__', 'toString', 'constructor', 'duet-fake']) {
      expect(normalizeLegacyActionId(unknown)).toBeUndefined()
    }
  })
  it('accepts the single, duet and chained definitions used by the contract fixtures', () => {
    const result = validateActionLibrary(valid)
    expect(result.ok).toBe(true)
  })

  it('validates author options without dropping explicit zeros or allowing free-form conditions', () => {
    const draft = structuredClone(valid)
    draft.name = '森林点心'
    const steps = draft.composites[0]!.segments[0]!.steps
    Object.assign(steps[1]!, { prop: 'cookie', route: 'line' })
    steps[3]!.text = '一起分享吧！'
    Object.assign(draft.rules[0]!, { condition: 'near', weight: 0, afterMs: 90_000, cooldownMs: 0 })
    expect(validateActionLibrary(draft)).toEqual({ ok: true, value: draft })
    for (const [field, value] of Object.entries({ condition: 'x > y', weight: -1, afterMs: 86_400_001, cooldownMs: 0.5 })) {
      const trial = structuredClone(draft)
      Object.assign(trial.rules[0]!, { [field]: value })
      const check = validateActionLibrary(trial)
      expect(check.ok || check.diagnostics[0]?.path).toEqual('$.rules[0].' + field)
    }
    for (const change of [{ prop: 'unknown' }, { route: 'dynamic' }, { text: '错误轨道' }]) {
      const trial = structuredClone(draft)
      Object.assign(trial.composites[0]!.segments[0]!.steps[1]!, change)
      const check = validateActionLibrary(trial)
      expect(check.ok || check.diagnostics[0]?.path).toContain('$.composites[0].segments[0].steps[1].')
    }
  })

  it('rejects unknown fields, duplicate IDs and unknown references with paths', () => {
    const invalid = structuredClone(valid) as unknown as Record<string, unknown>
    ;(invalid.atoms as unknown as Record<string, unknown>[])[0]!.id = 'core:playing'
    ;(invalid.atoms as unknown as Record<string, unknown>[])[0]!.extra = true
    ;(invalid.composites as unknown as Record<string, unknown>[])[0]!.segments = [{
      id: 'x', startMs: 0, durationMs: 100, steps: [{ id: 'x', atMs: 0, durationMs: 1, kind: 'body', action: 'missing:nope' }],
    }]
    const result = validateActionLibrary(invalid)
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.diagnostics.some(item => item.code === 'unknown-field' && item.path.endsWith('.extra'))).toBe(true)
      expect(result.diagnostics.some(item => item.code === 'duplicate-id')).toBe(true)
      expect(result.diagnostics.some(item => item.code === 'unknown-reference')).toBe(true)
    }
  })

  it('rejects cycles, reversed markers and limits before execution', () => {
    const invalid = structuredClone(valid) as unknown as Record<string, unknown>
    ;(invalid.atoms as unknown as Record<string, unknown>[])[0]!.markers = [{ id: 'late', atMs: 100 }, { id: 'early', atMs: 10 }]
    ;(invalid.atoms as unknown as Record<string, unknown>[])[0]!.fallback = 'picnic:snack'
    ;(invalid.composites as unknown as Record<string, unknown>[])[0]!.fallback = 'picnic:bite'
    ;(invalid.composites as unknown as Record<string, unknown>[])[0]!.segments = Array.from({ length: LIMITS.segments + 1 }, (_, index) => ({
      id: 'segment-' + index, startMs: 0, durationMs: 1, steps: [],
    }))
    const result = validateActionLibrary(invalid)
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.diagnostics.some(item => item.code === 'marker-order')).toBe(true)
      expect(result.diagnostics.some(item => item.code === 'cycle')).toBe(true)
      expect(result.diagnostics.some(item => item.code === 'limit')).toBe(true)
    }
  })

  it('rejects overlapping body tracks and unreachable segment branches', () => {
    const invalid = structuredClone(valid) as unknown as Record<string, unknown>
    const composite = (invalid.composites as unknown as Record<string, unknown>[])[0]!
    composite.segments = [
      { id: 'start', startMs: 0, durationMs: 800, steps: [
        { id: 'body-a', atMs: 0, durationMs: 500, kind: 'body', action: 'picnic:bite', slot: 0 },
        { id: 'body-b', atMs: 400, durationMs: 300, kind: 'body', action: 'core:playing', slot: 0 },
      ], next: [{ id: 'missing' }] },
      { id: 'orphan', startMs: 900, durationMs: 100, steps: [] },
    ]
    const result = validateActionLibrary(invalid)
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.diagnostics.some(item => item.code === 'track-overlap')).toBe(true)
      expect(result.diagnostics.some(item => item.code === 'unknown-reference')).toBe(true)
      expect(result.diagnostics.some(item => item.code === 'unreachable-segment')).toBe(true)
    }
  })

  it('rejects unsafe script-like and external fields', () => {
    const invalid = structuredClone(valid) as unknown as Record<string, unknown>
    ;(invalid.atoms as unknown as Record<string, unknown>[])[0]!.script = 'alert(1)'
    ;(invalid.atoms as unknown as Record<string, unknown>[])[0]!.fallback = 'https://example.test/action'
    const result = validateActionLibrary(invalid)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.diagnostics.filter(item => item.code === 'unknown-field').length).toBeGreaterThanOrEqual(1)
  })
})
