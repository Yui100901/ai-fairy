import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const root = process.cwd()
const readJson = file => JSON.parse(readFileSync(join(root, file), 'utf8'))
const fail = message => {
  throw new Error('A11 动作迁移检查失败：' + message)
}
const expect = (condition, message) => {
  if (!condition) fail(message)
}
const unique = (items, label) => {
  const seen = new Set()
  for (const item of items) {
    expect(!seen.has(item), label + '存在重复项：' + item)
    seen.add(item)
  }
  return seen
}

const builtin = readJson('src/appearance/builtinActions.json')
const duets = readJson('src/appearance/duetActions.json')
const social = readJson('src/social/library.json')
const actionsSource = readFileSync(join(root, 'src/appearance/actions.ts'), 'utf8')
const storiesSource = readFileSync(join(root, 'src/play/duets.ts'), 'utf8')

const atoms = builtin.atoms ?? []
const atomIds = unique(atoms.map(atom => atom.id), '原子动作 ID')
const coreAtoms = atoms.filter(atom => atom.id.startsWith('core:'))
const duetAtoms = atoms.filter(atom => atom.id.startsWith('duet:'))
expect(coreAtoms.length === 15, '标准动作应为 15 个，实际为 ' + coreAtoms.length)
expect(duetAtoms.length === 26, '专属动作应为 26 个，实际为 ' + duetAtoms.length)

const actionNames = [...actionsSource.matchAll(/^\\s{2}([a-z]+):/gm)].map(match => match[1])
expect(actionNames.length === 15, 'actions.ts 标准入口应为 15 个，实际为 ' + actionNames.length)
unique(actionNames, '标准入口')
for (const name of actionNames) expect(atomIds.has('core:' + name), '标准入口缺少 builtin 原子：' + name)

const duetKeys = Object.keys(duets)
expect(duetKeys.length === 26, 'duetActions.json 应为 26 个键，实际为 ' + duetKeys.length)
unique(duetKeys, '专属键')
for (const key of duetKeys) {
  expect(/^duet-[a-z0-9-]+$/.test(key), '专属键格式错误：' + key)
  expect(atomIds.has(key.replace('-', ':')), '专属键没有对应动作原子：' + key)
  expect(Array.isArray(duets[key]) && duets[key].length > 0, '专属键没有显示名称：' + key)
}

const entries = new Set(['demo', 'shortcut', 'rule'])
for (const atom of atoms) {
  expect(Array.isArray(atom.entries) && atom.entries.length > 0, atom.id + ' 没有入口')
  for (const entry of atom.entries) expect(entries.has(entry), atom.id + ' 使用未知入口：' + entry)
  if (atom.fallback) expect(atomIds.has(atom.fallback), atom.id + ' 的回退不存在：' + atom.fallback)
}
const composites = social.composites ?? []
expect(composites.length === 15, '社交场景应为 15 个，实际为 ' + composites.length)
const compositeIds = unique(composites.map(composite => composite.id), '社交场景 ID')
for (const composite of composites) {
  expect(composite.id.startsWith('social:'), '社交场景 ID 必须使用 social: 前缀：' + composite.id)
  expect(composite.slots === 2, composite.id + ' 必须是双宠场景')
  expect(Array.isArray(composite.segments) && composite.segments.length > 0, composite.id + ' 没有分段')
  const stepIds = []
  for (const segment of composite.segments) {
    expect(Number.isInteger(segment.startMs) && Number.isInteger(segment.durationMs), composite.id + ' 分段时间无效')
    expect(segment.durationMs > 0, composite.id + ' 分段时长必须大于 0')
    for (const step of segment.steps ?? []) {
      stepIds.push(step.id)
      expect(step.slot === 0 || step.slot === 1, composite.id + ' 含有未知角色槽位')
      expect(Number.isInteger(step.atMs) && Number.isInteger(step.durationMs) && step.durationMs > 0,
        composite.id + ' 含有无效步骤时间')
    }
  }
  unique(stepIds, composite.id + ' 步骤 ID')
}
unique(compositeIds, '社交场景 ID')

const storyMatches = [...storiesSource.matchAll(/\\['[^']+',\\s*'([^']+)',\\s*'([^']+)'/g)]
expect(storyMatches.length === 16, 'duets.ts 剧目应为 16 个，实际为 ' + storyMatches.length)
for (const [, left, right] of storyMatches) {
  expect(duetKeys.includes(left), '剧目引用未知动作：' + left)
  expect(duetKeys.includes(right), '剧目引用未知动作：' + right)
}

console.log('A11 动作迁移检查通过：15 个标准动作、26 个专属键、15 个社交场景、16 个双宠剧目；未发现重复 ID、悬空回退或未知入口。')
