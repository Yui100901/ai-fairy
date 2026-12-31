import { LEGACY_ACTION_ALIASES, type ActionId, type ActionLibrary, type ActionRule,
  type AtomicAction, type CompositeAction, type Segment, type Step } from '../../appearance/actionProtocol'
import type { BindingLayer } from '../../appearance/catalog'
import { newId } from '../model'
import type { ActionDocument } from './api'

export type Definition = AtomicAction | CompositeAction | ActionRule
export type Section = 'atoms' | 'composites' | 'rules'
export const sections = { atoms: '原子', composites: '组合', rules: '规则模板' } as const
export const events = {
  'pet.summon': '召唤', 'pet.head': '摸头', 'pet.idle': '空闲',
  'pet.play': '玩耍', 'pet.land': '落地', 'pet.arrive': '到达',
}
export const conditions = { always: '不限', near: '靠近', familiar: '熟悉', alone: '独处' } as const

export function blankDocument(id = 'studio-' + newId().replaceAll('-', '').slice(0, 12)): ActionDocument {
  return { library: { format: 'ai-fairy-actions', version: 1, id, name: '我的动作库',
    revision: 1, atoms: [], composites: [], rules: [] }, bindings: [] }
}
export function definitions(library: ActionLibrary): Definition[] {
  return [...library.atoms, ...library.composites, ...library.rules]
}
export function kind(item: Definition): Section {
  return 'event' in item ? 'rules' : 'segments' in item ? 'composites' : 'atoms'
}
function unique(base: string, ids: Set<string>) {
  const prefix = base.slice(0, 32)
  let key = prefix
  for (let i = 2; ids.has(key); i++) key = prefix.slice(0, 31 - String(i).length) + '-' + i
  ids.add(key)
  return key
}
export function nextKey(rows: { id: string }[], base: string) {
  return unique(base, new Set(rows.map(r => r.id)))
}
function actionId(library: ActionLibrary, base: string): ActionId {
  const used = [...definitions(library).map(d => d.id), ...(library.dependencies?.flatMap(d => d.actions) ?? [])]
    .filter(id => id.startsWith(library.id + ':')).map(id => id.split(':')[1]!)
  return `${library.id}:${unique(base, new Set(used))}`
}

// Only attach a dependency if it is genuinely external. Copied legacy atoms
// get a fresh identity and can still use their original built-in movement.
export function useBuiltin(library: ActionLibrary, action: ActionId) {
  if (!Object.values(LEGACY_ACTION_ALIASES).includes(action) ||
    definitions(library).some(d => d.id === action) ||
    library.dependencies?.some(d => d.actions.includes(action))) return
  const deps = library.dependencies ??= []
  const builtin = deps.find(d => d.sourceId === 'builtin')
  if (builtin) builtin.actions.push(action)
  else deps.push({ sourceId: 'builtin', major: 1, actions: [action] })
}
export function copyDocument(source: ActionDocument, id = blankDocument().library.id): ActionDocument {
  const copy = structuredClone(source)
  const library = copy.library
  const local = new Set<string>()
  const keys = new Map<ActionId, ActionId>()
  const inherited: ActionId[] = []
  for (const item of definitions(library)) {
    const original = item.id
    item.id = `${id}:${unique(original.split(':')[1]!, local)}`
    keys.set(original, item.id)
    if ('durationMs' in item && !item.fallback && Object.values(LEGACY_ACTION_ALIASES).includes(original)) {
      inherited.push(original)
    }
  }
  const mapped = (key: ActionId) => keys.get(key) ?? key
  for (const item of [...library.atoms, ...library.composites]) if (item.fallback) item.fallback = mapped(item.fallback)
  for (const group of library.composites) for (const part of group.segments) {
    if (part.choice?.receive) part.choice.receive.action = mapped(part.choice.receive.action)
    for (const step of part.steps) if (step.action) step.action = mapped(step.action)
  }
  for (const rule of library.rules) rule.action = mapped(rule.action)
  for (const binding of copy.bindings) binding.actionId = mapped(binding.actionId)
  if (library.hidden) library.hidden = library.hidden.map(mapped)
  library.name = [...(library.name || library.id)].slice(0, 75).join('') + ' 副本'
  library.id = id
  library.major = 1
  library.revision = 1
  for (const original of inherited) {
    const atom = library.atoms.find(a => a.id === mapped(original))!
    atom.fallback = original
    useBuiltin(library, original)
  }
  return copy
}
export function setBinding(document: ActionDocument, appearanceId: string, id: ActionId, layer: BindingLayer) {
  document.bindings = document.bindings.filter(b => b.actionId !== id || b.appearanceId !== appearanceId)
  if (layer !== null) document.bindings.push({ appearanceId, actionId: id, candidates: layer === 'skip' ? null : layer })
}
export function getBinding(document: ActionDocument, appearance: string, id: ActionId): BindingLayer {
  const row = document.bindings.find(b => b.appearanceId === appearance && b.actionId === id)
  return row ? row.candidates ?? 'skip' : null
}
export function removeAction(document: ActionDocument, id: ActionId) {
  const library = document.library
  library.atoms = library.atoms.filter(item => item.id !== id)
  library.composites = library.composites.filter(item => item.id !== id)
  library.rules = library.rules.filter(item => item.id !== id)
  library.hidden = library.hidden?.filter(key => key !== id)
  document.bindings = document.bindings.filter(row => row.actionId !== id)
}
export function ruleTargets(library: ActionLibrary) {
  return [...library.atoms, ...library.composites].filter(item =>
    item.entries.includes('rule') && ('segments' in item ? item.slots : item.requiredSlots ?? 1) === 1)
}

export function addAtom(library: ActionLibrary, snack = false) {
  const atom: AtomicAction = {
    id: actionId(library, snack ? 'bite' : 'atom'), name: snack ? '咬一口' : '新原子',
    tags: snack ? ['点心'] : [], durationMs: 1200, entries: ['demo', 'shortcut', 'rule'],
    broadcast: true, markers: [], fallback: 'core:playing',
  }
  library.atoms.push(atom)
  useBuiltin(library, 'core:playing')
  return atom
}
export function addRule(library: ActionLibrary, target?: ActionId) {
  const options = ruleTargets(library)
  const rule: ActionRule = {
    id: actionId(library, 'idle'), name: '空闲时互动', entries: ['rule'], event: 'pet.idle',
    action: options.find(item => item.id === target)?.id ?? options[0]?.id ?? addAtom(library, true).id,
    priority: 10, weight: 1, afterMs: 90_000, cooldownMs: 90_000, condition: 'always',
  }
  library.rules.push(rule)
  return rule
}

export type Pattern = 'blank' | 'snack' | 'duet' | 'choice' | 'receipt' | 'relay' | 'cookies'
export function addGroup(library: ActionLibrary, pattern: Pattern, selected?: ActionId, swap = false) {
  if (pattern === 'receipt' || pattern === 'choice' || pattern === 'relay' || pattern === 'cookies') {
    const slots = pattern === 'choice' || pattern === 'receipt' ? 1 : pattern === 'relay' ? 3 : 2
    useBuiltin(library, 'core:playing')
    useBuiltin(library, 'core:happy')
    const part = (id: string, startMs: number, roles: number[], text: string): Segment => ({
      id, startMs, durationMs: startMs === 0 ? 6000 : 1800,
      steps: [...roles.map((slot): Step => ({ id: 'act' + slot, slot, kind: 'body', atMs: 0,
        durationMs: startMs === 0 ? 6000 : 1800, action: startMs === 0 ? 'core:playing' : 'core:happy' })),
      { id: 'say', slot: roles[0]!, kind: 'dialogue', atMs: 0, durationMs: 1400, text }],
    })
    const all = Array.from({ length: slots }, (_, n) => n)
    const intro = part('start', 0, slots === 3 ? [0, 1] : all, slots === 3 ? '接力开始！' : '饼干被发现啦！')
    intro.next = [{ id: 'share' }, { when: 'near', id: 'hide' }]
    intro.choice = { version: 1, slot: 0, question: slots === 3 ? '交给谁？' : '饼干怎么办？',
      atMs: 1400, durationMs: 4600, options: [
        { id: 'give', label: slots === 3 ? '交给第三棒' : '分享', target: 'share' },
        { id: 'hold', label: slots === 3 ? '自己留下' : '藏好', target: 'hide' },
      ] }
    const group: CompositeAction = { id: actionId(library, pattern), slots,
      name: { receipt: '星星签收', choice: '单宠限时选择', cookies: '双宠偷吃与分享', relay: '三宠接力' }[pattern],
      entries: slots === 1 ? ['demo', 'shortcut'] : ['demo'], tags: ['互动剧情'],
      segments: [intro, part('share', 6000, slots === 3 ? [1, 2] : all, slots === 3 ? '接住啦！' : '分你一半！'),
        part('hide', 6000, [0], '先收好吧！')] }
    if (pattern === 'receipt') {
      intro.next = [{ id: 'hide' }]
      intro.steps[1]!.text = '这颗星星送给你！'
      intro.choice.question = '请签收星星'
      intro.choice.options[0]!.label = '接住'
      intro.choice.options[1]!.label = '稍后'
      intro.choice.receive = { action: 'core:playing', hotspot: 'star', idleHotspot: 'star-idle',
        atMs: 1400, durationMs: 4600, option: 'give' }
      group.segments[1]!.steps[1]!.text = '收到啦，晚安！'
      group.segments[2]!.steps[1]!.text = '那我先收好啦。'
    }
    library.composites.push(group)
    return group
  }
  const atom = library.atoms.find(a => a.id === selected) ?? library.atoms[0] ?? addAtom(library, true)
  const duet = pattern === 'duet'
  const lead = duet && swap ? 1 : 0
  const other = 1 - lead
  const body = (id: string, slot: number, durationMs = 1200): Step =>
    ({ id, slot, kind: 'body', atMs: 0, durationMs, action: atom.id })
  const cookie = (id: string, atMs: number, durationMs: number, slot?: number): Step =>
    ({ id, slot, kind: 'prop', atMs, durationMs, prop: 'cookie', route: 'arc' })
  const line = (id: string, slot: number, text: string): Step =>
    ({ id, slot, kind: 'dialogue', atMs: 0, durationMs: 1200, text })
  const intro: Segment = { id: 'start', startMs: 0, durationMs: 1200, steps: [body('bite', lead)] }
  const group: CompositeAction = {
    id: actionId(library, pattern === 'blank' ? 'scene' : pattern),
    name: duet ? '双宠偷吃' : pattern === 'snack' ? '单宠点心' : '新组合',
    tags: pattern === 'blank' ? [] : ['点心'], slots: duet ? 2 : 1,
    entries: duet ? ['demo'] : ['demo', 'rule', 'shortcut'], segments: [intro],
  }
  // The floating pet can perform the single-role body and line without a stage.
  if (pattern === 'snack') intro.steps.push(
    { ...cookie('cookie', 0, 1200, lead), optional: true }, line('taste', lead, '好香呀！'),
  )
  if (duet) {
    // Both roles retain the selected atom and their own appearance bindings.
    // If the author calibrated two contacts, align the flight exactly.
    const [a, b] = atom.markers
    const pair = a && b && a.atMs > 0 && a.atMs < b.atMs && b.atMs < atom.durationMs && atom.durationMs <= 58_800
    const duration = pair ? atom.durationMs : 1200
    const give = pair ? a.atMs : 300
    const receive = pair ? b.atMs : 900
    intro.durationMs = duration
    intro.steps = [body('bite', lead, duration), body('watch', other, duration),
      cookie('take', 0, give, other), cookie('air', give, receive - give), cookie('catch', receive, duration - receive, lead)]
    intro.next = [{ id: 'share' }, { id: 'caught', when: 'near' }]
    group.segments.push(
      { id: 'share', startMs: duration, durationMs: 1200, steps: [body('enjoy', other), line('share', lead, '一人一半！')] },
      { id: 'caught', startMs: duration, durationMs: 1200, steps: [body('hide', lead), line('caught', other, '被发现啦！')] },
    )
  }
  library.composites.push(group)
  return group
}

// Work on a copy for the dry run. Keep every branch in the draft and on disk.
export function simulation(library: ActionLibrary, near: boolean, force: Record<string, string> = {}): ActionLibrary {
  const copy = structuredClone(library)
  for (const group of copy.composites) {
    const path: Segment[] = []
    let segment = group.segments[0]
    while (segment && !path.includes(segment)) {
      path.push(segment)
      const forced = force[group.id + '/' + segment.id]
      const edge: { id: string } | undefined = forced ? { id: forced } :
        (near && segment.next?.find(e => e.when === 'near')) || segment.next?.find(e => !e.when)
      delete segment.choice
      segment.next = edge ? [{ id: edge.id }] : []
      segment = group.segments.find(part => part.id === edge?.id)
    }
    group.segments = path
  }
  return copy
}
