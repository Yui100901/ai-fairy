import { actionNames } from '../../appearance/actions'
import { semanticId } from '../../appearance/hotspots'
import type { Interactions, Part, PartEmotion, PartGesture, PartRule, PartStage } from '../../appearance/partBindings'
import { standardParts } from './parts'

export type Choice = { id: string; name: string }
export const gestures: Record<PartGesture, string> = {
  tap: '单击', double: '双击', hold: '长按', stroke: '轻抚', tickle: '挠痒', repeat: '连戳',
  grip: '抓取拖动', release: '释放', prop: '道具',
}
export const emotions: Record<PartEmotion, string> = {
  joy: '喜悦', sadness: '悲伤', anger: '生气', fear: '害怕', surprise: '惊讶',
  curiosity: '好奇', affection: '亲近', jealousy: '嫉妒', embarrassment: '害羞', boredom: '无聊',
}
export const stages: Record<PartStage, string> = {
  head: '摸头', clingy: '黏人', soothed: '安抚', body: '碰身体', curious: '好奇', weary: '疲倦',
  upset: '委屈', angry: '生气', lift: '提起', long: '长时间提起', swing: '摇摆', shake: '晃动', release: '放下',
}

const actionId = /^[a-z][a-z0-9_-]{0,31}:[a-z][a-z0-9_-]{0,31}$/

export function feedbackOptions(actions: readonly Choice[], lines: readonly Choice[]) {
  const moves = new Map(Object.entries(actionNames).map(([id, name]) => ['core:' + id, name]))
  for (const { id, name } of actions) {
    if (!id.startsWith('core:') && actionId.test(id) && !moves.has(id)) moves.set(id, name)
  }
  const words = new Map(lines.filter(item => semanticId.test(item.id)).map(({ id, name }) => [id, name]))
  return { moves, words }
}

export type Feedback = ReturnType<typeof feedbackOptions>

export function labelOk(name: string, max: number) {
  return !!name && name === name.trim() && !/[\p{Cc}\p{Cs}]/u.test(name) && [...name].length <= max
}

export function partCatalog(author: Interactions, value: Interactions) {
  const parts = new Map(standardParts.map(part => [part.id, part]))
  for (const part of [...author.parts ?? [], ...value.parts ?? []]) {
    if (!standardParts.some(p => p.id === part.id)) parts.set(part.id, part)
  }
  return parts
}

export function group(data: Interactions, partId: string, gesture: PartGesture) {
  return data.rules?.filter(r => r.partId === partId && r.gesture === gesture) ?? []
}

export function groupMode(rows: PartRule[]) {
  if (!rows.length) return 'author'
  const row = rows[0]!
  return rows.length === 1 && row.disabled && !row.stage && !row.whenEmotion ? 'disabled' : 'custom'
}

// This is a configuration preview only. Timing, probability and actual
// eligibility are owned by the native receiver.
export function sourceOf(parts: Map<string, Part>, author: Interactions, value: Interactions,
  partId: string, gesture: PartGesture) {
  const seen = new Set<string>()
  let id: string | undefined = partId
  while (id && !seen.has(id)) {
    seen.add(id)
    const local = group(value, id, gesture)
    const rows = local.length ? local : group(author, id, gesture)
    const part = parts.get(id)
    if (rows.length) {
      const source = local.length ? '当前精灵' : '形象作者'
      return { label: source + (id === partId ? '' : ' · 父级 ' + (part?.name ?? id)), rows }
    }
    id = part?.parent ?? (part?.base !== part?.id ? part?.base : undefined)
  }
  return { label: '通用头身反馈', rows: [] }
}

export function withGroup(data: Interactions, partId: string, gesture: PartGesture, rows: PartRule[]) {
  const saved = data.rules ?? []
  const inGroup = (r: PartRule) => r.partId === partId && r.gesture === gesture
  const at = saved.findIndex(inGroup)
  const rules = saved.filter(r => !inGroup(r))
  rules.splice(at < 0 ? rules.length : at, 0, ...rows)
  const next = { ...data }
  if (rules.length) next.rules = rules
  else delete next.rules
  return next
}

export function uniqueRuleId(author: Interactions, value: Interactions, pending: PartRule[]) {
  const ids = new Set([...author.rules ?? [], ...value.rules ?? [], ...pending].map(r => r.id))
  let i = 1
  while (ids.has('part-rule-' + i)) i++
  return 'part-rule-' + i
}

export function tableError(author: Interactions, value: Interactions) {
  const local = value.rules ?? []
  const kept = author.rules?.filter(r => !group(value, r.partId, r.gesture).length) ?? []
  if (local.length + kept.length > 128) return '合并作者设置后超过 128 条规则，请先删除其他规则。'
  const ids = new Set<string>()
  for (const rule of [...kept, ...local]) {
    if (ids.has(rule.id)) return '合并后规则编号重复 · ' + rule.id
    ids.add(rule.id)
  }
  return ''
}

function bounded(value: number | undefined, low: number, high: number) {
  return value === undefined || (Number.isInteger(value) && value >= low && value <= high)
}

export function ruleError(rule: PartRule, options: Feedback) {
  if (!semanticId.test(rule.id) || !semanticId.test(rule.partId)) return '编号需要 1 至 64 个英文字母、数字、下划线或连字符。'
  if (!bounded(rule.priority, 0, 255)) return '优先级应为 0 到 255 的整数。'
  if (!bounded(rule.weight, 1, 1000)) return '权重应为 1 到 1000 的整数。'
  if (!bounded(rule.cooldownMs, 0, 3600000)) return '冷却时间应为 0 到 3600000 毫秒的整数。'
  if (rule.disabled) return ''
  if (rule.action && !options.moves.has(rule.action)) return '当前形象缺少动作 · ' + rule.action
  if (rule.lineId && !options.words.has(rule.lineId)) return '当前形象缺少台词 · ' + rule.lineId
  if (rule.lineId && rule.line) return '引用台词和自写短句只能选择一种。'
  if (rule.line && !labelOk(rule.line, 140)) return '短句最多 140 个字，首尾不能留空或含控制字符。'
  if (!rule.line && !rule.lineId && !rule.action && !rule.emotion) return '请至少设置动作、台词或情绪中的一项。'
  return ''
}

export function ruleSummary(rule: PartRule, options: Feedback) {
  const conditions = [rule.stage && stages[rule.stage], rule.whenEmotion && emotions[rule.whenEmotion]]
  const responses = rule.disabled ? ['禁用'] : [
    rule.action && (options.moves.get(rule.action) ?? '缺少动作 ' + rule.action),
    rule.line && '「' + rule.line + '」',
    rule.lineId && (options.words.get(rule.lineId) ?? '缺少台词 ' + rule.lineId),
    rule.emotion && '情绪 ' + emotions[rule.emotion],
  ]
  return [...conditions, ...responses].filter(Boolean).join(' · ') || '待设置反馈'
}
