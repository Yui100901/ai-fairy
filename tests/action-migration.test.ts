import { expect, it, vi } from 'vitest'
import { inventory, old, storyId, verifyMigration } from '../scripts/action-migration.mjs'
import { actionNames, actionPose, type Action } from '../src/appearance/actions'
import { ACTION_ID, normalizeLegacyActionId, validateActionLibrary } from '../src/appearance/actionProtocol'
import { builtinLibrary as builtin, relayLines } from '../src/appearance/builtinLibrary'
import { builtinSnapshot } from '../src/appearance/catalog'
import aliases from '../src/appearance/duetActions.json'
import { duetName, isDuet } from '../src/appearance/duetCatalog'
import { autoView, modelClip, type ClipOverrides, type ModelInfo } from '../src/appearance/model3d'
import { actionName, feedback, maxShortcuts, shortcutIds, shortcuts, type Shortcut } from '../src/pet/Play'
import shortcutPlans from '../src/pet/shortcuts.json'
import { catalogKey, demoQuery, favoriteKey, initialFilters, registered } from '../src/play/demoCatalog'
import storyPlans from '../src/play/stories.json'
import { placement, standardTake, stories } from '../src/play/duets'
import { legacyKeys, rehearsal, sample } from '../src/play/score'
import { inbox, opportunity } from '../src/runtime/opportunity'
import { perform, type Cue } from '../src/social/scene'
import type { Line, Scene } from '../src/studio/model'
import { resolveBehavior, sceneAction, sceneHistory } from '../src/studio/scenes'

// Compare one live resolver against data extracted from the last pre-migration
// tree. No second listener, random draw, sound or settlement runs alongside it.
it('keeps the generated crosswalk complete and distinguishes events from actions', () => {
  expect(old.revision).toBe('feb4731b6108e03e9390e84771134d7dc2a5c6eb')
  verifyMigration()
  const groups = inventory()
  expect(groups.map(g => g.rows.length)).toEqual([15, 5, 9, 5, 15, 26, 16])
  for (const { rows } of groups) for (const [, id] of rows) {
    if (id.startsWith('pet.')) expect(Object.hasOwn(old.events, id.slice(4))).toBe(true)
    else expect(id).toMatch(ACTION_ID)
  }
})

it('keeps legacy atom names, entries and broadcast permissions unambiguous', () => {
  expect(validateActionLibrary(builtin)).toMatchObject({ ok: true })
  expect(actionNames).toMatchObject(old.names)
  expect(aliases).toMatchObject(old.duet)
  for (const [key, name] of Object.entries(old.names)) {
    const id = 'core:' + key
    expect(normalizeLegacyActionId(key)).toBe(id)
    expect(builtin.atoms.filter(atom => atom.id === id)).toMatchObject([
      { name, entries: ['demo', 'shortcut', 'rule'], broadcast: true },
    ])
    expect(actionPose(key)).toBe(old.defaults[key])
    expect(actionPose(id)).toBe(old.defaults[key])
  }
  expect(new Set(Object.values(old.defaults))).toEqual(new Set(old.poses))
  for (const [key, [name]] of Object.entries(old.duet)) {
    const id = key.replace(/^duet-/, 'duet:')
    expect(normalizeLegacyActionId(key)).toBe(id)
    expect(isDuet(key) && duetName(key)).toBe(name)
    expect(builtin.atoms.filter(atom => atom.id === id)).toMatchObject([
      { name, entries: ['demo'], broadcast: false },
    ])
  }
})

it('keeps one demo card per legacy atom or social score even after a duplicate snapshot', () => {
  const snapshot = builtinSnapshot({ entry: 'demo' })
  const cards = demoQuery({ ...snapshot, items: snapshot.items.concat(snapshot.items) }, {
    entry: 'demo', revision: snapshot.revision, filters: initialFilters,
    favorites: new Set(), checked: new Map(), cast: [], linked: false,
  })
  const expected = new Set(inventory().flatMap(table => table.rows.map(([, id]) => id))
    .filter(id => /^(core|duet|social):/.test(id)))
  for (const id of expected) {
    const key = catalogKey(builtin.id, normalizeLegacyActionId(id)!)
    expect(cards.filter(c => c.key === key)).toMatchObject([{ slots: id.startsWith('social:') ? 2 : 1 }])
  }
  for (const entry of ['shortcut', 'rule'] as const) {
    const matches = builtinSnapshot({ entry }).items.map(item => item.actionId)
    expect(matches).toEqual(expect.arrayContaining(Object.keys(old.names).map(name => 'core:' + name)))
    expect(matches.some(id => expected.has(id) && !id.startsWith('core:'))).toBe(false)
  }
})

it.each(['glb', 'vrm'] as const)('preserves %s clip order after each missing or disabled binding', type => {
  const actions = Object.keys(old.names) as Action[]
  const model: ModelInfo = {
    assetId: 1, type, view: autoView, expressions: [],
    clips: Object.fromEntries(actions.map((key, i) => [key, i])),
    animations: actions.map(() => ({ name: '', duration: 1 })),
  }
  for (const action of actions) {
    const overrides: ClipOverrides = {}
    const missing = { ...model, clips: { ...model.clips } }
    for (const key of new Set([action, ...(old.related[action] ?? []), 'idle'] as Action[])) {
      const index = actions.indexOf(key)
      expect(index).toBeGreaterThanOrEqual(0)
      expect(modelClip(model, action, overrides)).toBe(index)
      expect(modelClip(missing, action)).toBe(index)
      overrides[key] = null
      delete missing.clips[key]
    }
    expect(modelClip(model, action, overrides)).toBeUndefined()
    expect(modelClip(missing, action)).toBeUndefined()
  }
})

function checkController(previous: string, id: string, label: string, slots: number) {
  const key = 'host/' + id
  expect(favoriteKey(previous)).toBe(key)
  expect(favoriteKey(key)).toBe(key)
  expect(registered.some(card => card.key === previous)).toBe(false)
  expect(registered.filter(card => card.key === key)).toMatchObject([{ label, slots, max: slots === 1 ? 3 : 2 }])
}

it('keeps all nine shortcut responses and distinguishes unset from explicitly empty', () => {
  const keys = Object.keys(old.shortcuts) as Shortcut[]
  expect(shortcutIds.filter(key => Object.hasOwn(old.shortcuts, key))).toEqual(keys)
  expect(maxShortcuts).toBe(old.maxShortcuts)
  expect(shortcuts()).toEqual(old.defaultShortcuts)
  expect(shortcuts([])).toEqual([])
  expect(shortcuts(['jump', 'jump', 'unknown', ...keys])).toEqual(['jump', 'ball', 'snack', 'sleep'])
  for (const key of keys) {
    const [name, body] = old.shortcuts[key]!
    const id = 'shortcut:' + key
    const plans = shortcutPlans.filter(row => row.id === id)
    expect(plans).toMatchObject([{
      slots: 1, name, action: normalizeLegacyActionId(body.action), pose: body.pose, message: body.message,
    }])
    expect(plans[0]!.durationMs).toBe(body.ms)
    expect(!!plans[0]!.toy).toBe(!!body.toy)
    expect(!!plans[0]!.default).toBe(old.defaultShortcuts.includes(key))
    expect([actionName(key), feedback[key]]).toEqual([name, body])
    expect(shortcuts([key])).toEqual([key])
    checkController('host/toy-' + key, id, name, 1)
  }
})

it.each(Object.keys(old.events) as Scene[])('admits one pet.%s gesture and draws once when eligible', scene => {
  const source = scene === 'summon' ? 'house' : scene === 'idle' ? 'clock' : 'window'
  const ticket = opportunity(source, `pet.${scene}`, 'p', 0, scene, 1000)
  const owner = inbox('p')
  expect(owner.receive(ticket, 1000, false)).toBe(false)
  expect(owner.receive(ticket, 1000, true)).toBe(true)
  expect(owner.receive({ ...ticket, member: 1 }, 1000, true)).toBe(false)

  const history = sceneHistory()
  const eligible = { ...resolveBehavior().event(scene), cooldown: 2 }
  const line: Line = { id: scene, scene, text: '回应', cooldown: 5, priority: 0, weight: 1, voice: 'silent' }
  const draw = vi.fn(() => 0)
  expect(sceneAction[scene]).toBe(old.events[scene])
  expect(history.choose([line], scene, { ...eligible, enabled: false }, 1000, draw)).toBeUndefined()
  expect(history.choose([], scene, eligible, 1000, draw)).toBeUndefined()
  const prepared = history.prepare([line], scene, eligible, 1000, draw)!
  expect(prepared.choice).toEqual({ line, action: old.events[scene], message: line.text })
  expect(history.ready(scene, eligible, 1005)).toBe(true)
  expect(prepared.commit(1010)).toEqual(prepared.choice)
  expect(prepared.commit(1011)).toBeUndefined()
  expect(history.ready(scene, eligible, 3009)).toBe(false)
  expect(history.ready(scene, eligible, 3010)).toBe(true)
  expect(history.choose([line], scene, eligible, 3010, draw)).toBeUndefined()
  // Replaying the old receipt after both cooldowns must not replay the line.
  expect(prepared.commit(7000)).toBeUndefined()
  expect(draw).toHaveBeenCalledTimes(1)
})

function cue(action: Cue['action'], role: Cue['role']): Cue {
  return { action, role, interaction: 1, segment: 0, start: 1000, duration: old.social[action]![0] }
}

it.each(Object.keys(old.social) as Cue['action'][])('preserves both %s roles at every beat boundary', action => {
  const [duration, roles] = old.social[action]!
  const cards = builtin.composites.filter(c => c.id === 'social:' + action)
  expect(cards).toMatchObject([{ slots: 2, entries: ['demo'] }])
  const score = rehearsal(cards[0]!, [legacyKeys, legacyKeys])
  expect(score.duration).toBe(duration)
  for (const role of [0, 1] as const) {
    const part = cue(action, role)
    expect(perform({ ...part, start: null }, 1000, false)).toBeUndefined()
    expect(perform(part, 999, false)).toBeUndefined()
    expect(perform(part, 1000 + duration, false)).toBeUndefined()
    const beats = roles[role]
    for (const [index, [at, body, message = '']] of beats.entries()) {
      const until = beats[index + 1]?.[0] ?? duration
      for (const elapsed of [at, until - 1]) {
        const result = perform(part, 1000 + elapsed, false)
        expect(result).toMatchObject({ action: body, message })
        const clip = action === 'snack' && role === 0 && elapsed < 2100 ? 'duet-snack' : body
        expect(sample(score, elapsed).roles[role]).toMatchObject({ action: clip, message })
        const local = elapsed - role * 250
        expect(perform(part, 1000 + elapsed, true)).toEqual({
          action: local >= 0 && local < 550 ? 'listening' : 'idle', message: '',
        })
      }
    }
  }
})

it('retains the alternate snack ending and the second relay handoff', () => {
  const snack = builtin.composites.find(c => c.id === 'social:snack')!
  const branch = snack.segments[0]!.next!.find(edge => edge.when === 'spotted')!
  const alternate = snack.segments.find(s => s.id === branch.id)!
  expect(alternate).toMatchObject({ startMs: 2100, durationMs: 2100 })
  expect(alternate.steps).toEqual(expect.arrayContaining([
    expect.objectContaining({ kind: 'body', slot: 1, action: 'duet:startle' }),
    expect.objectContaining({ kind: 'dialogue', slot: 1, text: '有人来了！' }),
  ]))
  const paper = builtin.composites.find(c => c.id === 'social:paper')!
  const pass = paper.segments[0]!.steps.find(step => step.text === '接住！')!
  expect(relayLines[pass.id]).toBe('接着传！')
  const sender = { ...cue('snack', 0), spotted: true }
  expect(perform(sender, 3099, false)?.duet).toBe('duet-snack')
  expect(perform(sender, 3100, false)).toEqual({ action: 'idle', message: '我什么都没拿！' })
  expect(perform({ ...sender, role: 1 }, 3100, false)).toEqual({
    action: 'touched', message: '有人来了！', duet: 'duet-startle',
  })
  expect(perform({ ...cue('paper', 0), segment: 1 }, 1000, false)?.message).toBe('接着传！')
  expect(perform({ ...cue('paper', 1), segment: 1 }, 2700, false)?.message).toBe('接到啦！')
})

it('pairs the 26 exact parts into 16 stories with their original lines and shared contact point', () => {
  const legacy = stories.slice(0, old.stories.length)
  expect(legacy).toEqual(old.stories)
  for (const [name, left, right, lead, reply] of old.stories) {
    const id = storyId(left, right)
    expect(storyPlans.filter(row => row.id === id)).toMatchObject([{
      name, slots: 2, left: normalizeLegacyActionId(left), right: normalizeLegacyActionId(right), lead, reply,
    }])
    checkController('host/story-' + left + '-' + right, id, name, 2)
  }
  for (const untouched of ['host/duet', 'published/custom/shortcut:ball', 'starmail/starmail:paper']) {
    expect(favoriteKey(untouched)).toBe(untouched)
  }
  const ids = new Set(stories.map(([, left, right]) => storyId(left, right)))
  expect(ids.size).toBe(stories.length)
  expect(new Set(legacy.flatMap(([, left, right]) => [left, right]))).toEqual(new Set(Object.keys(old.duet)))
  for (const frames of [1, 4, 5]) {
    const first = standardTake(frames, 0)
    expect(first).toMatchObject({ first: 0, key: Math.floor((frames - 1) / 2), last: frames - 1 })
    expect(placement({ ...first, mirror: true })).toEqual(placement(standardTake(frames, 1)))
  }
})
