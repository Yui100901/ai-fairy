// Check both layouts during the cutover. Only parse the old lists as data.
// No UI, model files, desktop listeners or historical Git objects are required.
import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { actionNames, actionPose } from '../src/appearance/actions.ts'
import { normalizeLegacyActionId, validateActionLibrary } from '../src/appearance/actionProtocol.ts'
import { inventory, migrationDocument, old, storyId, verifyMigration } from './action-migration.mts'
import { readEvents, readLegacyShortcuts, readLegacyStories } from './read-action-baseline.mts'

const file = path => new URL('../' + path, import.meta.url)
const read = path => readFileSync(file(path), 'utf8')
const json = path => JSON.parse(read(path))
const builtin = json('src/appearance/builtinActions.json')
const { composites } = json('src/social/library.json')
const result = validateActionLibrary({ ...builtin, composites: [...builtin.composites, ...composites] })
if (!result.ok) throw Error(JSON.stringify(result.diagnostics, null, 2))
const atoms = new Map(result.value.atoms.map(a => [a.id, a]))

for (const [prefix, expected] of [['core:', old.names], ['duet:', old.duet]]) {
  const ids = [...atoms.keys()].filter(id => id.startsWith(prefix))
  assert.equal(ids.length, Object.keys(expected).length, prefix + ' 动作数量')
}
assert.deepEqual(actionNames, old.names, '标准名称')
assert.deepEqual(json('src/appearance/duetActions.json'), old.duet, '专属键和别名')
for (const [key, name] of Object.entries(old.names)) {
  const id = 'core:' + key
  assert.equal(normalizeLegacyActionId(key), id)
  assert.equal(actionPose(id), old.defaults[key], id)
  assert.equal(atoms.get(id)?.name, name, id)
  assert.deepEqual(atoms.get(id)?.entries, ['demo', 'shortcut', 'rule'], id)
}
for (const [key, [name]] of Object.entries(old.duet)) {
  const id = key.replace(/^duet-/, 'duet:')
  assert.equal(normalizeLegacyActionId(key), id)
  assert.equal(atoms.get(id)?.name, name, id)
  assert.deepEqual(atoms.get(id)?.entries, ['demo'], id)
}
for (const atom of atoms.values()) {
  assert(atom.entries.length, atom.id + ' 缺少入口')
  if (atom.fallback) assert(atoms.has(atom.fallback), atom.id + ' 缺少替代原子')
}
assert.deepEqual(new Set(Object.values(old.defaults)), new Set(old.poses), '内置姿态')
assert.deepEqual(readEvents(read('src/studio/scenes.ts')), old.events, '事件默认动作')
assert.deepEqual(composites.map(c => c.id).sort(), Object.keys(old.social).map(k => 'social:' + k).sort(), '社交场景')
for (const { id, slots, segments } of composites) {
  assert.equal(slots, 2, id)
  const seen = new Set()
  const cast = new Set()
  for (const segment of segments) for (const step of segment.steps) {
    assert(!seen.has(step.id), id + ' 步骤重复 ' + step.id)
    seen.add(step.id)
    assert(step.slot === 0 || step.slot === 1, id + ' 未指定角色')
    assert(step.durationMs > 0, id + ' 步骤时长为零')
    if (step.kind === 'body') {
      assert(atoms.has(step.action), id + ' 缺少原子 ' + step.action)
      cast.add(step.slot)
    }
  }
  assert.equal(cast.size, 2, id + ' 需要两名参与者')
}

const legacy = new Set()
const shortcuts = 'src/pet/shortcuts.json'
const stories = 'src/play/stories.json'
if (existsSync(file(shortcuts))) {
  const expected = Object.entries(old.shortcuts).map(([key, [name, body]]) => ({
    id: 'shortcut:' + key, name, slots: 1, action: 'core:' + body.action,
    pose: body.pose, message: body.message,
    ...(body.ms !== undefined && { durationMs: body.ms }),
    ...(old.defaultShortcuts.includes(key) && { default: true }),
    ...(body.toy && { toy: true }),
  }))
  assert.deepEqual(json(shortcuts), expected, shortcuts)
} else {
  assert.deepEqual(readLegacyShortcuts(read('src/pet/Play.tsx')), {
    shortcuts: old.shortcuts, defaultShortcuts: old.defaultShortcuts, maxShortcuts: old.maxShortcuts,
  })
  legacy.add(shortcuts)
}
if (existsSync(file(stories))) {
  const expected = old.stories.map(([name, left, right, lead, reply]) => ({
    id: storyId(left, right), name, slots: 2,
    left: normalizeLegacyActionId(left), right: normalizeLegacyActionId(right), lead, reply,
  }))
  assert.deepEqual(json(stories), expected, stories)
} else {
  assert.deepEqual(readLegacyStories(read('src/play/duets.ts')), old.stories)
  legacy.add(stories)
}

if (process.argv[2] === '--write') writeFileSync(file('docs/action-migration.md'), migrationDocument())
verifyMigration(legacy)
console.log(inventory().map(t => t.title + ' ' + t.size).join(' · '))
