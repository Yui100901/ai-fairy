import type { Interactions, Part, PartGesture, PartRule } from '../../appearance/partBindings'
import { partById } from './parts'
import { partCatalog, ruleError, tableError, uniqueRuleId, withGroup, type Feedback } from './partRuleOptions'

export interface SavedGroup {
  partId: string
  part?: Part
  gesture: PartGesture
  rows: PartRule[]
}

// A source is the original's saved override, never another owner's settings
// or a library fetched using an old installation ID.
export function savedGroups(data: Interactions) {
  const groups = new Map<string, SavedGroup>()
  for (const row of data.rules ?? []) {
    const { partId, gesture } = row
    const key = partId + ':' + gesture
    const group = groups.get(key)
    if (group) group.rows.push(row)
    else groups.set(key, { partId, gesture, rows: [row], part: partById(partId, data.parts) })
  }
  return groups
}

// An empty string explicitly drops an obsolete reference. Absence means
// the user hasn't reviewed the destination yet, even for an identical ID.
export interface Replacements {
  moves: ReadonlyMap<string, string>
  words: ReadonlyMap<string, string | { text: string }>
}

function portable(action: string, options: Feedback) {
  return action.startsWith('core:') && options.moves.has(action)
}

export function references(rows: PartRule[], options: Feedback) {
  const moves = new Set<string>(), words = new Set<string>()
  for (const r of rows) {
    if (r.disabled) continue
    if (r.action && !portable(r.action, options)) moves.add(r.action)
    if (r.lineId) words.add(r.lineId)
  }
  return { moves, words }
}

// Copy only fields shared by the v3 semantic rule protocol. Geometry, author
// annotations, source-specific assets and further profile fields stay put.
function transfer(row: PartRule, partId: string, options: Feedback, links: Replacements) {
  const next: PartRule = { id: row.id, partId, gesture: row.gesture }
  if (row.stage) next.stage = row.stage
  if (row.whenEmotion) next.whenEmotion = row.whenEmotion
  if (row.priority !== undefined) next.priority = row.priority
  if (row.weight !== undefined) next.weight = row.weight
  if (row.cooldownMs !== undefined) next.cooldownMs = row.cooldownMs
  if (row.disabled !== undefined) next.disabled = row.disabled
  if (row.disabled) return next
  if (row.emotion) next.emotion = row.emotion
  if (row.line) next.line = row.line
  if (row.action) {
    const action = portable(row.action, options) ? row.action : links.moves.get(row.action)
    if (action) next.action = action
  }
  if (row.lineId) {
    const word = links.words.get(row.lineId)
    if (typeof word === 'object') next.line = word.text
    else if (word) next.lineId = word
  }
  return next
}

export function reuseGroup(source: SavedGroup, partId: string, options: Feedback, links: Replacements,
  author: Interactions, value: Interactions): { error?: string; next?: Interactions; rows?: PartRule[] } {
  const target = partCatalog(author, value).get(partId)
  if (!target || !source.rows.length || (source.part && target.base !== source.part.base) ||
      (partById(source.partId) && source.partId !== partId)) {
    return { error: '请在当前形象中选择对应的部位。' }
  }
  const refs = references(source.rows, options)
  if ([...refs.moves].some(k => !links.moves.has(k)) || [...refs.words].some(k => !links.words.has(k)))
    return { error: '请逐项核对当前形象中的动作和台词。' }

  const reserved = new Set([...author.rules ?? [], ...value.rules ?? []]
    .filter(r => r.partId !== partId || r.gesture !== source.gesture).map(r => r.id))
  const rows: PartRule[] = []
  for (const original of source.rows) {
    if (original.partId !== source.partId || original.gesture !== source.gesture)
      return { error: '来源反馈组已变化，请重新选择。' }
    const row = transfer(original, partId, options, links)
    if (row.line === '') return { error: '请填写自写短句，或选择移除此引用。' }
    if (reserved.has(row.id)) row.id = uniqueRuleId(author, value, [...source.rows, ...rows])
    const error = ruleError(row, options)
    if (error) return { error: '第 ' + (rows.length + 1) + ' 条 · ' + error }
    reserved.add(row.id)
    rows.push(row)
  }
  const next = withGroup(value, partId, source.gesture, rows)
  const error = tableError(author, next)
  return error ? { error } : { rows, next }
}
