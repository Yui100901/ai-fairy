import builtin from './builtinActions.json' with { type: 'json' }

export const ACTION_LIBRARY_FORMAT = 'ai-fairy-actions'
export const ACTION_LIBRARY_VERSION = 1
export const ACTION_ID = /^[a-z][a-z0-9_-]{0,31}:[a-z][a-z0-9_-]{0,31}$/
// Legacy names remain valid only for registered built-in atoms. Neither a
// new pack nor a property of Object.prototype can add an alias.
export const LEGACY_ACTION_ALIASES: Readonly<Record<string, ActionId>> = Object.freeze(
  Object.fromEntries(builtin.atoms.flatMap(({ id }) => {
    if (id.startsWith('core:')) return [[id.slice(5), id as ActionId]]
    if (id.startsWith('duet:')) return [[id.replace(':', '-'), id as ActionId]]
    return []
  })),
)

export const ACTION_OPERATIONS = ['catalog.query', 'action.inspect', 'session.start', 'session.ack', 'session.control', 'library.validate', 'library.publish', 'binding.patch', 'rule.patch'] as const
export type ActionOperation = typeof ACTION_OPERATIONS[number]

export const LIMITS = {
  atoms: 256, composites: 128, rules: 256, segments: 16, steps: 64, expandedSteps: 1024,
  maxPathMs: 60_000, slots: 3,
} as const

export type ActionId = `${string}:${string}`
export type EntryPoint = 'demo' | 'shortcut' | 'rule'
export type StepKind = 'body' | 'gaze' | 'expression' | 'prop' | 'dialogue' | 'sound' | 'motion' | 'host'
export type Capability = 'body' | 'gaze' | 'expression' | 'prop' | 'dialogue' | 'sound' | 'motion' | 'host'
export interface Marker { id: string; atMs: number }
export interface AtomicAction {
  id: ActionId; name: string; tags: string[]; entries: EntryPoint[]; broadcast?: boolean
  durationMs: number; markers: Marker[]; fallback?: ActionId
  capabilities?: Capability[]; requiredSlots?: number
}
export interface Step {
  id: string; atMs: number; durationMs: number; kind: StepKind
  action?: ActionId; marker?: string; slot?: number; optional?: boolean
  text?: string; prop?: 'star' | 'plane' | 'cookie'; route?: 'arc' | 'line'
}
// All times are relative to the segment, with an exclusive end.
export interface PropReceipt {
  action: ActionId
  hotspot: string
  option: string
  atMs: number
  durationMs: number
  idleHotspot?: string
}
export interface TimedChoice {
  receive?: PropReceipt
  version: 1
  slot: number
  question: string
  atMs: number
  durationMs: number
  options: { id: string; label: string; target: string }[]
}

export interface Segment {
  id: string; startMs: number; durationMs: number; steps: Step[]
  next?: { id: string; when?: string }[]
  choice?: TimedChoice
}
export interface CompositeAction {
  id: ActionId; name: string; tags: string[]; entries: EntryPoint[]
  slots: number; segments: Segment[]; fallback?: ActionId
}
export interface ActionRule {
  id: ActionId; name: string; entries: EntryPoint[]; event: string
  action: ActionId; priority?: number
  weight?: number; cooldownMs?: number; afterMs?: number
  condition?: 'always' | 'near' | 'familiar' | 'alone'
}
export interface ActionDependency { sourceId: string; major: number; actions: ActionId[] }
export interface ActionLibrary {
  name?: string; major?: number; dependencies?: ActionDependency[]; hidden?: ActionId[]
  format: typeof ACTION_LIBRARY_FORMAT; version: typeof ACTION_LIBRARY_VERSION
  id: string; revision: number; atoms: AtomicAction[]
  composites: CompositeAction[]; rules: ActionRule[]
}

export interface ActionBinding { action: ActionId; slot: number; revision: number; }
export interface ActionProtocolRequest { operation: ActionOperation; libraryId: string; revision?: number; }


export interface ActionDiagnostic { code: string; path: string; message: string }
export function normalizeLegacyActionId(value: string): ActionId | undefined {
  if (ACTION_ID.test(value)) return value as ActionId
  return Object.hasOwn(LEGACY_ACTION_ALIASES, value) ? LEGACY_ACTION_ALIASES[value] : undefined
}
export type ActionValidation = { ok: true; value: ActionLibrary } | { ok: false; diagnostics: ActionDiagnostic[] }

function issue(diagnostics: ActionDiagnostic[], code: string, path: string, message: string) {
  diagnostics.push({ code, path, message })
}
function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}
function string(value: unknown): value is string { return typeof value === 'string' }
function label(value: unknown, limit: number): value is string {
  return string(value) && !!value.trim() && [...value].length <= limit && !/[\u0000-\u001f\u007f-\u009f]/.test(value)
}
function integer(value: unknown): value is number { return typeof value === 'number' && Number.isInteger(value) }
function array(value: unknown): value is unknown[] { return Array.isArray(value) }
function keys(value: Record<string, unknown>, allowed: readonly string[], path: string, out: ActionDiagnostic[]) {
  for (const key of Object.keys(value)) if (!allowed.includes(key)) issue(out, 'unknown-field', path + '.' + key, '不允许未知字段')
}
function id(value: unknown, path: string, out: ActionDiagnostic[]): value is ActionId {
  if (!string(value) || !ACTION_ID.test(value)) {
    issue(out, 'invalid-id', path, '动作 ID 必须是 namespace:key，且每段 1–32 个小写字符')
    return false
  }
  return true
}
function boundedInt(value: unknown, min: number, max: number, path: string, out: ActionDiagnostic[]) {
  if (!integer(value) || value < min || value > max) {
    issue(out, 'invalid-number', path, `必须是 ${min}–${max} 的整数`)
    return false
  }
  return true
}
function strings(value: unknown, path: string, out: ActionDiagnostic[], max: number) {
  if (!array(value) || value.length > max || value.some(item => !string(item) || !item.trim())) {
    issue(out, 'invalid-list', path, `必须是最多 ${max} 个非空字符串`)
    return false
  }
  return true
}

export function validateActionLibrary(input: unknown): ActionValidation {
  const diagnostics: ActionDiagnostic[] = []
  if (!object(input)) return { ok: false, diagnostics: [{ code: 'not-object', path: '$', message: '动作库必须是对象' }] }
  keys(input, ['format', 'version', 'id', 'name', 'revision', 'atoms', 'composites', 'rules', 'major', 'dependencies', 'hidden'], '$', diagnostics)
  if (input.format !== ACTION_LIBRARY_FORMAT) issue(diagnostics, 'invalid-format', '$.format', '动作库格式不匹配')
  if (input.version !== ACTION_LIBRARY_VERSION) issue(diagnostics, 'unsupported-version', '$.version', '只支持动作库 v1')
  if (!string(input.id) || !/^[a-z][a-z0-9_-]{0,31}$/.test(input.id)) issue(diagnostics, 'invalid-library-id', '$.id', '动作库 ID 不合法')
  if (input.name !== undefined && !label(input.name, 80)) issue(diagnostics, 'invalid-name', '$.name', '请填写 1–80 字的库名')
  boundedInt(input.revision, 0, Number.MAX_SAFE_INTEGER, '$.revision', diagnostics)
  const atoms = array(input.atoms) ? input.atoms : []
  const composites = array(input.composites) ? input.composites : []
  const rules = array(input.rules) ? input.rules : []
  if (!array(input.atoms) || atoms.length > LIMITS.atoms) issue(diagnostics, 'limit', '$.atoms', '原子动作数量超限')
  if (!array(input.composites) || composites.length > LIMITS.composites) issue(diagnostics, 'limit', '$.composites', '组合动作数量超限')
  if (!array(input.rules) || rules.length > LIMITS.rules) issue(diagnostics, 'limit', '$.rules', '规则数量超限')
  const all = new Set<string>()
  if (input.major !== undefined) boundedInt(input.major, 1, 0xffffffff, '$.major', diagnostics)
  const sources = new Set<string>()
  if (input.dependencies !== undefined) {
    if (!array(input.dependencies) || input.dependencies.length > 32) issue(diagnostics, 'limit', '$.dependencies', '依赖超过 32 个来源')
    else input.dependencies.forEach((dep, index) => {
      const path = '$.dependencies[' + index + ']'
      if (!object(dep)) { issue(diagnostics, 'invalid-dependency', path, '依赖必须是对象'); return }
      keys(dep, ['sourceId', 'major', 'actions'], path, diagnostics)
      if (!string(dep.sourceId) || !/^[a-z][a-z0-9_-]{0,31}$/.test(dep.sourceId) || sources.has(dep.sourceId) || dep.sourceId === input.id) {
        issue(diagnostics, 'invalid-dependency', path, '依赖来源无效、重复或自引用')
      } else sources.add(dep.sourceId)
      boundedInt(dep.major, 1, 0xffffffff, path + '.major', diagnostics)
      if (!array(dep.actions) || !dep.actions.length || dep.actions.length > 256) issue(diagnostics, 'invalid-dependency', path, '需声明所用动作')
      else for (const action of dep.actions) if (id(action, path + '.actions', diagnostics)) {
        if (all.has(action)) issue(diagnostics, 'invalid-dependency', path, '依赖动作重复')
        all.add(action)
      }
    })
  }
  const references = new Map<string, string[]>()
  for (const [index, raw] of atoms.entries()) {
    const path = `$.atoms[${index}]`
    if (!object(raw)) { issue(diagnostics, 'not-object', path, '原子动作必须是对象'); continue }
    keys(raw, ['id', 'name', 'tags', 'entries', 'broadcast', 'durationMs', 'markers', 'fallback', 'capabilities', 'requiredSlots'], path, diagnostics)
    if (id(raw.id, path + '.id', diagnostics)) {
      if (all.has(raw.id)) issue(diagnostics, 'duplicate-id', path + '.id', '动作 ID 已存在'); else all.add(raw.id)
    }
    if (!label(raw.name, 80)) issue(diagnostics, 'invalid-name', path + '.name', '名称不能为空且最多 80 字符')
    strings(raw.tags, path + '.tags', diagnostics, 16)
    if (!array(raw.entries) || raw.entries.some(e => !['demo', 'shortcut', 'rule'].includes(String(e)))) issue(diagnostics, 'invalid-entry', path + '.entries', '入口只能是 demo、shortcut 或 rule')
    boundedInt(raw.durationMs, 1, LIMITS.maxPathMs, path + '.durationMs', diagnostics)
    if (raw.broadcast !== undefined && typeof raw.broadcast !== 'boolean') issue(diagnostics, 'invalid-boolean', path + '.broadcast', '必须是布尔值')
    if (raw.requiredSlots !== undefined) boundedInt(raw.requiredSlots, 1, LIMITS.slots, path + '.requiredSlots', diagnostics)
    if (raw.capabilities !== undefined) strings(raw.capabilities, path + '.capabilities', diagnostics, 8)
    const markers = array(raw.markers) ? raw.markers : []
    if (!array(raw.markers) || markers.length > 32) issue(diagnostics, 'limit', path + '.markers', '标记数量超限')
    let previous = -1
    for (const [markerIndex, marker] of markers.entries()) {
      const markerPath = `${path}.markers[${markerIndex}]`
      if (!object(marker)) { issue(diagnostics, 'not-object', markerPath, '标记必须是对象'); continue }
      keys(marker, ['id', 'atMs'], markerPath, diagnostics)
      if (!string(marker.id) || !/^[a-z][a-z0-9_-]{0,31}$/.test(marker.id)) issue(diagnostics, 'invalid-marker', markerPath + '.id', '标记 ID 不合法')
      if (boundedInt(marker.atMs, 0, Number(raw.durationMs) || LIMITS.maxPathMs, markerPath + '.atMs', diagnostics) && Number(marker.atMs) < previous) issue(diagnostics, 'marker-order', markerPath + '.atMs', '标记必须按时间递增')
      previous = Number(marker.atMs)
    }
    if (raw.fallback !== undefined && id(raw.fallback, path + '.fallback', diagnostics)) references.set(raw.id as string, [raw.fallback])
  }
  for (const [index, raw] of composites.entries()) {
    const path = `$.composites[${index}]`
    if (!object(raw)) { issue(diagnostics, 'not-object', path, '组合动作必须是对象'); continue }
    keys(raw, ['id', 'name', 'tags', 'entries', 'slots', 'segments', 'fallback'], path, diagnostics)
    if (id(raw.id, path + '.id', diagnostics)) {
      if (all.has(raw.id)) issue(diagnostics, 'duplicate-id', path + '.id', '动作 ID 已存在'); else all.add(raw.id)
    }
    if (!label(raw.name, 80)) issue(diagnostics, 'invalid-name', path + '.name', '名称不能为空且最多 80 字符')
    strings(raw.tags, path + '.tags', diagnostics, 16)
    if (!array(raw.entries) || raw.entries.some(e => !['demo', 'shortcut', 'rule'].includes(String(e)))) issue(diagnostics, 'invalid-entry', path + '.entries', '入口只能是 demo、shortcut 或 rule')
    boundedInt(raw.slots, 1, LIMITS.slots, path + '.slots', diagnostics)
    const segments = array(raw.segments) ? raw.segments : []
    if (!array(raw.segments) || segments.length > LIMITS.segments || !segments.length) issue(diagnostics, 'limit', path + '.segments', '组合必须包含不超过 16 个分段')
    const segmentIds = new Set<string>()
    const transitionTargets = new Map<string, string[]>()
    let total = 0
    for (const [segmentIndex, segment] of segments.entries()) {
      const segmentPath = `${path}.segments[${segmentIndex}]`
      if (!object(segment)) { issue(diagnostics, 'not-object', segmentPath, '分段必须是对象'); continue }
      keys(segment, ['id', 'startMs', 'durationMs', 'steps', 'next', 'choice'], segmentPath, diagnostics)
      if (!string(segment.id) || !/^[a-z][a-z0-9_-]{0,31}$/.test(segment.id)) issue(diagnostics, 'invalid-segment', segmentPath + '.id', '分段 ID 不合法')
      else if (segmentIds.has(segment.id)) issue(diagnostics, 'duplicate-id', segmentPath + '.id', '分段 ID 已存在')
      else segmentIds.add(segment.id)
      boundedInt(segment.startMs, 0, LIMITS.maxPathMs, segmentPath + '.startMs', diagnostics)
      boundedInt(segment.durationMs, 1, LIMITS.maxPathMs, segmentPath + '.durationMs', diagnostics)
      total = Math.max(total, Number(segment.startMs) + Number(segment.durationMs))
      const steps = array(segment.steps) ? segment.steps : []
      if (!array(segment.steps) || steps.length > LIMITS.steps) issue(diagnostics, 'limit', segmentPath + '.steps', '分段步骤数量超限')
      transitionTargets.set(String(segment.id), checkBranches(segment, segments, Number(raw.slots), segmentPath, diagnostics))
      if (segment.next !== undefined && !array(segment.next)) issue(diagnostics, 'invalid-list', segmentPath + '.next', '分支必须是数组')
      for (const [stepIndex, step] of steps.entries()) {
        const stepPath = `${segmentPath}.steps[${stepIndex}]`
        if (!object(step)) { issue(diagnostics, 'not-object', stepPath, '步骤必须是对象'); continue }
        keys(step, ['id', 'atMs', 'durationMs', 'kind', 'action', 'marker', 'slot', 'optional', 'text', 'prop', 'route'], stepPath, diagnostics)
        if (!string(step.id) || !/^[a-z][a-z0-9_-]{0,31}$/.test(step.id)) issue(diagnostics, 'invalid-step', stepPath + '.id', '步骤 ID 不合法')
        boundedInt(step.atMs, 0, LIMITS.maxPathMs, stepPath + '.atMs', diagnostics)
        boundedInt(step.durationMs, 0, LIMITS.maxPathMs, stepPath + '.durationMs', diagnostics)
        if (!['body', 'gaze', 'expression', 'prop', 'dialogue', 'sound', 'motion', 'host'].includes(String(step.kind))) issue(diagnostics, 'invalid-kind', stepPath + '.kind', '步骤能力不支持')
        if (step.text !== undefined && (step.kind !== 'dialogue' || !label(step.text, 180))) {
          issue(diagnostics, 'invalid-text', stepPath + '.text', '仅对白轨道可填 1–180 字的文字')
        }
        if (step.prop !== undefined && (step.kind !== 'prop' || !string(step.prop) || !['star', 'plane', 'cookie'].includes(step.prop))) {
          issue(diagnostics, 'invalid-prop', stepPath + '.prop', '仅道具轨道支持星星、纸飞机或饼干')
        }
        if (step.route !== undefined && (step.kind !== 'prop' || !string(step.route) || !['arc', 'line'].includes(step.route))) {
          issue(diagnostics, 'invalid-route', stepPath + '.route', '仅道具轨道支持弧线或直线')
        }
        if (step.action !== undefined && id(step.action, stepPath + '.action', diagnostics)) {
          const list = references.get(raw.id as string) ?? []; list.push(step.action); references.set(raw.id as string, list)
        }
        if (step.slot !== undefined) boundedInt(step.slot, 0, Math.max(0, Number(raw.slots) - 1), stepPath + '.slot', diagnostics)
        if (step.marker !== undefined && (!string(step.marker) || !/^[a-z][a-z0-9_-]{0,31}$/.test(step.marker))) issue(diagnostics, 'invalid-marker', stepPath + '.marker', '步骤标记不合法')
      }
      const tracks = new Map<string, Array<[number, number]>>()
      for (const step of steps) {
        if (!object(step) || !['body', 'motion'].includes(String(step.kind)) || step.slot === undefined) continue
        const key = String(step.slot) + ':' + String(step.kind)
        const range: [number, number] = [Number(step.atMs), Number(step.atMs) + Number(step.durationMs)]
        const prior = tracks.get(key) ?? []
        if (prior.some(([start, end]) => range[0] < end && start < range[1])) issue(diagnostics, 'track-overlap', segmentPath + '.steps', '同一角色的身体轨道不能重叠')
        prior.push(range); tracks.set(key, prior)
      }
    }
    for (const [segmentId, targets] of transitionTargets) {
      for (const target of targets) if (!segmentIds.has(target)) issue(diagnostics, 'unknown-reference', path + '.segments[' + segmentId + '].next', '分支目标不存在：' + target)
    }
    if (segmentIds.size) {
      const reachable = new Set<string>(), queue = [segments[0] && object(segments[0]) ? String(segments[0].id) : '']
      while (queue.length) { const current = queue.shift()!; if (!current || reachable.has(current)) continue; reachable.add(current); for (const target of transitionTargets.get(current) ?? []) queue.push(target) }
      for (const segmentId of segmentIds) if (!reachable.has(segmentId)) issue(diagnostics, 'unreachable-segment', path + '.segments', '存在不可达分段：' + segmentId)
      const visitingSegments = new Set<string>(), visitedSegments = new Set<string>()
      const visitSegment = (segmentId: string) => {
        if (visitingSegments.has(segmentId)) { issue(diagnostics, 'cycle', path + '.segments', '分段分支不能形成循环'); return }
        if (visitedSegments.has(segmentId)) return
        visitingSegments.add(segmentId); for (const target of transitionTargets.get(segmentId) ?? []) visitSegment(target)
        visitingSegments.delete(segmentId); visitedSegments.add(segmentId)
      }
      if (segments[0] && object(segments[0])) visitSegment(String(segments[0].id))
    }
    if (total > LIMITS.maxPathMs) issue(diagnostics, 'limit', path + '.segments', '组合最长路径不得超过 60 秒')
    if (raw.fallback !== undefined && id(raw.fallback, path + '.fallback', diagnostics)) {
      const list = references.get(raw.id as string) ?? []; list.push(raw.fallback); references.set(raw.id as string, list)
    }
  }
  for (const [index, raw] of rules.entries()) {
    const path = `$.rules[${index}]`
    if (!object(raw)) { issue(diagnostics, 'not-object', path, '规则必须是对象'); continue }
    keys(raw, ['id', 'name', 'entries', 'event', 'action', 'priority', 'weight', 'cooldownMs', 'afterMs', 'condition'], path, diagnostics)
    if (id(raw.id, path + '.id', diagnostics)) {
      if (all.has(raw.id)) issue(diagnostics, 'duplicate-id', path + '.id', '动作 ID 已存在'); else all.add(raw.id)
    }
    if (!label(raw.name, 80)) issue(diagnostics, 'invalid-name', path + '.name', '名称不能为空且最多 80 字符')
    if (!string(raw.event) || !/^[a-z][a-z0-9_.-]{0,63}$/.test(raw.event)) issue(diagnostics, 'invalid-event', path + '.event', '事件名称不合法')
    if (!array(raw.entries) || raw.entries.some(e => e !== 'rule')) issue(diagnostics, 'invalid-entry', path + '.entries', '规则只能从 rule 入口触发')
    if (raw.priority !== undefined) boundedInt(raw.priority, -1000, 1000, path + '.priority', diagnostics)
    if (raw.weight !== undefined) boundedInt(raw.weight, 0, 1000, path + '.weight', diagnostics)
    if (raw.cooldownMs !== undefined) boundedInt(raw.cooldownMs, 0, 86_400_000, path + '.cooldownMs', diagnostics)
    if (raw.afterMs !== undefined) boundedInt(raw.afterMs, 0, 86_400_000, path + '.afterMs', diagnostics)
    if (raw.condition !== undefined && (!string(raw.condition) || !['always', 'near', 'familiar', 'alone'].includes(raw.condition))) {
      issue(diagnostics, 'invalid-condition', path + '.condition', '请选择已支持的触发条件')
    }
    if (!id(raw.action, path + '.action', diagnostics)) continue
    const list = references.get(raw.id as string) ?? []; list.push(raw.action); references.set(raw.id as string, list)
  }
  if (input.hidden !== undefined && (!array(input.hidden) ||
    input.hidden.some(key => !string(key) || !all.has(key)) || new Set(input.hidden).size !== input.hidden.length)) {
    issue(diagnostics, 'invalid-hidden', '$.hidden', '隐藏的动作编号不存在或重复')
  }
  for (const [source, targets] of references) {
    for (const target of targets) if (!all.has(target)) issue(diagnostics, 'unknown-reference', `$.actions[${source}]`, `引用的动作不存在：${target}`)
  }
  const visiting = new Set<string>(), visited = new Set<string>()
  const visit = (source: string) => {
    if (visiting.has(source)) { issue(diagnostics, 'cycle', `$.actions[${source}]`, '动作引用不能形成循环'); return }
    if (visited.has(source)) return
    visiting.add(source); for (const target of references.get(source) ?? []) visit(target)
    visiting.delete(source); visited.add(source)
  }
  for (const source of references.keys()) visit(source)
  return diagnostics.length ? { ok: false, diagnostics } : { ok: true, value: input as unknown as ActionLibrary }
}

const local = /^[a-z][a-z0-9_-]{0,31}$/
const plain = (value: unknown, limit: number) => typeof value === 'string' && value.trim() &&
  [...value].length <= limit && !/[\u0000-\u001f\u007f-\u009f<>]|:\/\/|www\.|(?:javascript|data|mailto|file):/i.test(value)
const record = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x)
const identifier = (x: unknown): x is string => typeof x === 'string' && local.test(x)
const number = (x: unknown, min: number, max: number): x is number =>
  typeof x === 'number' && Number.isInteger(x) && x >= min && x <= max
const chance = /^v1:chance:([1-9][0-9]?|100)$/
const bond = /^v1:bond:([0-2]):([0-2]):([36])$/

export function checkBranches(part: Record<string, unknown>, parts: unknown[], slots: number,
  path: string, diagnostics: ActionDiagnostic[]) {
  const targets: string[] = []
  const error = (field: string, message: string) => diagnostics.push({ code: 'invalid-branch', path: path + '.' + field, message })
  const choice = part.choice
  const edges = Array.isArray(part.next) ? part.next : []
  const extended = choice !== undefined || edges.some(e => record(e) && typeof e.when === 'string' && e.when.startsWith('v1:'))
  const target = (id: unknown, field: string) => {
    if (!identifier(id)) return error(field, '请指定目标分段')
    targets.push(id)
    const next = parts.find(s => record(s) && s.id === id)
    if (extended && (!record(next) || Number(next.startMs) < Number(part.startMs) + Number(part.durationMs))) {
      error(field, '分支必须跳转到当前段结束后的分段')
    }
  }
  if (extended && edges.filter(e => record(e) && e.when === undefined).length !== 1) error('next', '互动分段必须有一个默认出口')
  if (edges.length > 16) error('next', '同一段最多 16 条分支')
  const seen = new Set<unknown>()
  edges.forEach((e, i) => {
    const field = 'next[' + i + ']'
    if (!record(e) || Object.keys(e).some(k => k !== 'id' && k !== 'when')) return error(field, '无效分支')
    target(e.id, field + '.id')
    const rule = e.when
    if (seen.has(rule)) error(field + '.when', '分支条件重复')
    seen.add(rule)
    if (rule === undefined || identifier(rule)) return
    const pair = typeof rule === 'string' && bond.exec(rule)
    if (!(typeof rule === 'string' && chance.test(rule)) &&
        !(pair && pair[1] !== pair[2] && Number(pair[1]) < slots && Number(pair[2]) < slots)) {
      error(field + '.when', '条件版本、概率或关系角色无效')
    }
  })
  if (choice === undefined) return targets
  if (!record(choice) || choice.version !== 1 ||
    Object.keys(choice).some(k => !['version', 'slot', 'question', 'atMs', 'durationMs', 'options', 'receive'].includes(k))) {
    error('choice', '无效的限时选择或不支持的版本')
    return targets
  }
  if (!number(choice.slot, 0, slots - 1) || !Array.isArray(part.steps) ||
    !part.steps.some(step => record(step) && step.slot === choice.slot && !step.optional))
    error('choice.slot', '提问者须为本段出场的必选角色')
  if (!plain(choice.question, 96)) error('choice.question', '问题须为 1–96 字公开纯文本')
  if (!number(choice.atMs, 0, 60_000) || !number(choice.durationMs, 1, 60_000) ||
      choice.atMs + choice.durationMs > Number(part.durationMs)) error('choice.durationMs', '选择时段必须在本段时长内')
  if (!Array.isArray(choice.options) || !number(choice.options.length, 1, 3)) error('choice.options', '请选择 1–3 个选项')
  else {
    const ids = new Set<string>()
    choice.options.forEach((option, i) => {
      const field = 'choice.options[' + i + ']'
      if (!record(option) || Object.keys(option).some(k => !['id', 'label', 'target'].includes(k)) ||
          !identifier(option.id) || ids.has(option.id) || !plain(option.label, 24)) return error(field, '选项须有唯一编号和 1–24 字纯文本')
      ids.add(option.id)
      target(option.target, field + '.target')
    })
    if (choice.receive !== undefined) {
      const receive = choice.receive
      const field = 'choice.receive'
      const zone = (id: unknown) => typeof id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(id)
      if (slots !== 1 || !record(receive)) error(field, '仅单宠剧情可绑定道具')
      else {
        keys(receive, ['action', 'hotspot', 'option', 'atMs', 'durationMs', 'idleHotspot'], path + '.' + field, diagnostics)
        if (!zone(receive.hotspot) || (receive.idleHotspot !== undefined && !zone(receive.idleHotspot)))
          error(field + '.hotspot', '请填写 1–64 位字母、数字、短横线或下划线的热区编号')
        if (!identifier(receive.option) || !ids.has(receive.option)) error(field + '.option', '签收选项不存在')
        const start = Number(receive.atMs)
        const end = start + Number(receive.durationMs)
        if (!number(receive.atMs, 0, 59_999) || !number(receive.durationMs, 1, 60_000) || end > Number(part.durationMs) ||
          !string(receive.action) || !ACTION_ID.test(receive.action) ||
          !Array.isArray(part.steps) || !part.steps.some(step => record(step) && step.kind === 'body' &&
            step.slot === 0 && step.action === receive.action &&
            Math.max(start, Number(choice.atMs), Number(step.atMs)) < Math.min(end,
              Number(choice.atMs) + Number(choice.durationMs), Number(step.atMs) + Number(step.durationMs))))
          error(field + '.atMs', '签收时段须在本段内，且与提问及指定身体动作同时出现')
      }
    }
  }
  return targets
}

// The same small deterministic draw is used by the native coordinator.
// No relationship history is ever present in a solo package or rehearsal.
export function branchTarget(part: Segment, index: number, seed: number, answer?: string,
  near = false, score?: (a: number, b: number) => number | undefined) {
  const chosen = part.choice?.options.find(x => x.id === answer)
  if (chosen) return chosen.target
  const next = part.next?.find(({ when }, i) => {
    if (!when) return false
    if (when === 'near') return near
    const pair = bond.exec(when)
    if (pair) return (score?.(Number(pair[1]), Number(pair[2])) ?? 0) >= Number(pair[3])
    const percent = chance.exec(when)
    if (!percent) return false
    const draw = (Math.imul((seed ^ (index * 257 + i)) >>> 0, 1664525) + 1013904223) >>> 0
    return draw % 100 < Number(percent[1])
  })
  return (next ?? part.next?.find(edge => !edge.when))?.id
}
