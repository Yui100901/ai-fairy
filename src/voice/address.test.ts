import { expect, it } from 'vitest'
import { defaults } from '../profiles/model'
import { addressBook, resolveAddress } from './address'

const { pets } = defaults()
const { names } = addressBook(pets, { codex: 'ＦＡＩＲＹ, 小 白', antigravity: '小白猫' })

it.each([
  ['小白，解释 TCP', 'codex', '解释 TCP'],
  ['  小白  解释  ＴＣＰ　', 'codex', '解释  ＴＣＰ'],
  ['小白：“保留引号”', 'codex', '“保留引号”'],
  ['小白，.gitignore 如何生效', 'codex', '.gitignore 如何生效'],
  ['小白，./build 怎样运行', 'codex', './build 怎样运行'],
  ['小白，!flag 是什么', 'codex', '!flag 是什么'],
  ['小白 .env 怎么用', 'codex', '.env 怎么用'],
  ['「星星」：晚安', 'antigravity', '晚安'],
  ['Ｆａｉｒｙ, 3.1415', 'codex', '3.1415'],
  ['小  白，解释', 'codex', '解释'],
  ['小白', 'codex', ''],
  ['小白，。', 'codex', ''],
  ['小白、星星', undefined, ''],
  ['小白、星星，解释 TCP', undefined, '小白、星星，解释 TCP'],
  ['小白，小白，星星，解释 TCP', undefined, '小白，小白，星星，解释 TCP'],
  ['星星 Ｆａｉｒｙ, ./build', undefined, '星星 Ｆａｉｒｙ, ./build'],
  ['我问小白', undefined, '我问小白'],
  ['小白猫，解释', undefined, '小白猫，解释'],
  ['小白帮个忙', undefined, '小白帮个忙'],
  ['   ', undefined, ''],
] as const)('resolves %s by an explicit initial boundary', (text, id, body) => {
  const result = resolveAddress(text, names)
  expect(result.proposed).toBe(id)
  expect(result.bodyFor(id ?? 'codex')).toBe(body)
})

it('requires an explicit choice for overlaps and removes only a confirmed name', () => {
  const plain = addressBook(pets, {})
  expect(resolveAddress('小白猫', plain.names).proposed).toBeUndefined()
  const ambiguous = resolveAddress('小白猫，解释', names)
  expect(ambiguous.proposed).toBeUndefined()
  expect(ambiguous.bodyFor('codex')).toBe('小白猫，解释')
  expect(ambiguous.bodyFor('antigravity')).toBe('解释')
})

it('normalizes duplicate aliases, uncertain scores and homophones without guessing a target', () => {
  const book = addressBook(pets, { codex: 'ＦＯＯ, foo', antigravity: ' Foo ' })
  expect(book.duplicates).toEqual(['foo'])
  const shared = resolveAddress('FOO，聊聊', book.names)
  expect(shared.proposed).toBeUndefined()
  expect(shared.bodyFor('codex')).toBe('聊聊')
  for (const reason of ['lowConfidence', 'homophone'] as const) {
    expect(resolveAddress('小白，聊聊', names, reason).proposed).toBeUndefined()
  }
})
