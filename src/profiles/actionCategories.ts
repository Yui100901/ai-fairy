import { actionNames, type Action } from '../appearance/actions'
import { defaultShortcuts, isShortcut, actionName } from '../pet/shortcutCatalog'
import { bookId, defaultDialogue, scenes, type Behavior, type Library, type Rule, type Scene, type Studio } from '../studio/model'
import type { Patch, Profile } from './model'

export const categoryLabels = {
  daily: '日常自主', touch: '与我互动', partners: '伙伴互动',
  physics: '桌面物理', jobs: '工作与对话', notices: '提醒与监控',
} as const
export type ActionCategory = keyof typeof categoryLabels
export const categoryScenes: Record<ActionCategory, readonly Scene[]> = {
  daily: ['summon', 'idle'], touch: ['head', 'play'], partners: [], physics: ['land'], jobs: [], notices: [],
}
export function isCategory(page: string): page is ActionCategory {
  return Object.hasOwn(categoryLabels, page)
}

function format(rule: Rule | undefined) {
  if (!rule) return '继承'
  const flags = [
    rule.enabled === undefined ? '' : rule.enabled ? '开启' : '关闭',
    rule.action && actionNames[rule.action as Action],
    rule.cooldown !== undefined ? '冷却 ' + rule.cooldown + ' 秒' : '',
    rule.lineIds?.join('、'),
  ]
  return flags.filter(Boolean).join(' · ') || '继承'
}
const pinLabel = (id: string) => isShortcut(id) ? actionName(id) : id

// Import only explicitly authored presentation fields. A scene with no overrides
// must never erase the recipient's preferences. Both lookups use current book IDs.
export function planCopy(category: ActionCategory, source: Profile, target: Profile, studio?: Studio, book?: Library) {
  const changes: string[] = []
  const skipped: string[] = []
  const patch: Pick<Patch, 'behavior' | 'shortcuts'> = {}
  const original = target.behavior ?? {}
  const behavior: Behavior = { ...original }
  if (category === 'daily' && source.behavior?.idleSeconds !== undefined &&
      original.idleSeconds !== source.behavior.idleSeconds) {
    behavior.idleSeconds = source.behavior.idleSeconds
    changes.push('空闲间隔（秒） · ' + (original.idleSeconds ?? '继承') + ' → ' + behavior.idleSeconds)
  }
  const library = (p: Profile) => studio && bookId({ ...p, dialogue: p.dialogue ?? defaultDialogue() }, studio)
  const libraryId = library(target)
  const sameBook = !!libraryId && library(source) === libraryId && book?.id === libraryId
  for (const scene of categoryScenes[category]) {
    const from = source.behavior?.events?.[scene]
    if (!from) continue
    const before = original.events?.[scene]
    const rule = { ...before }
    if (from.enabled !== undefined) rule.enabled = from.enabled
    if (from.cooldown !== undefined) rule.cooldown = from.cooldown
    if (from.action) {
      if (Object.hasOwn(actionNames, from.action)) rule.action = from.action
      else skipped.push(scenes[scene] + ' · 动作未识别，保留原值')
    }
    if (from.lineIds) {
      if (!sameBook) skipped.push(scenes[scene] + ' · 台词库不同或不可用，保留原候选')
      else if (from.lineIds.some(id => !book.lines.some(line => line.id === id && line.scene === scene))) {
        skipped.push(scenes[scene] + ' · 台词已移除或场景不符，保留原候选')
      } else rule.lineIds = [...from.lineIds]
    }
    // Compare protocol values, never translated names or joined labels.
    if (before?.action !== rule.action || before?.cooldown !== rule.cooldown || before?.enabled !== rule.enabled ||
      JSON.stringify(before?.lineIds) !== JSON.stringify(rule.lineIds)) {
      changes.push(scenes[scene] + ' · ' + format(before) + ' → ' + format(rule))
      behavior.events = { ...behavior.events, [scene]: rule }
    }
  }
  if (changes.length) patch.behavior = behavior
  if (category === 'touch' && source.shortcuts) {
    const old = target.shortcuts ?? defaultShortcuts
    if (!source.shortcuts.every(isShortcut)) {
      skipped.push('快捷栏含外部引用，请在目标形象下重新绑定，原快捷栏未改动')
    } else if (source.shortcuts.join('/') !== old.join('/')) {
      changes.push('快捷栏 · ' + (old.map(pinLabel).join('、') || '空') + ' → ' +
        (source.shortcuts.map(pinLabel).join('、') || '空'))
      patch.shortcuts = [...source.shortcuts]
    }
  }
  return { changes, skipped, patch }
}
